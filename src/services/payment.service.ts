import { PaymentRepository } from "../repository/payment.repository";
import { ItemRepository } from "../repository/item.repository";
import {
  chargeWindowFor,
  isDeferredCharge,
  SAVE_CARD_FALLBACK_REASON,
} from "../helpers/charge-window.helper";
import { depositFor } from "../helpers/deposit.helper";
import { BookingRepository } from "../repository/booking.repository";
import { UserRepository } from "../repository/user.repository";
import { AppError } from "../middleware/error.middleware";
import { recordMoneyEvent } from "../helpers/money-event.helper";
/** Cents, from the booking's own stored breakdown — never recomputed. See pricing.helper.ts. */
const toCents = (v: unknown): number => Math.round(Number(v ?? 0) * 100);

const priceBreakdownCents = (pricing: Record<string, any> | undefined) => {
  if (!pricing) return undefined;
  const out: Record<string, number> = {};
  if (pricing.rentalAmount !== undefined) out.rental = toCents(pricing.rentalAmount);
  if (pricing.serviceFee !== undefined) out.renterFee = toCents(pricing.serviceFee);
  if (pricing.deliveryFee) out.delivery = toCents(pricing.deliveryFee);
  if (pricing.taxTotal !== undefined) out.tax = toCents(pricing.taxTotal);
  if (pricing.ownerPayout?.amount !== undefined) out.ownerPayout = toCents(pricing.ownerPayout.amount);
  if (pricing.ownerPayout?.commission !== undefined) {
    out.ownerCommission = toCents(pricing.ownerPayout.commission);
  }
  if (pricing.platform?.revenue !== undefined) out.platformRevenue = toCents(pricing.platform.revenue);
  return Object.keys(out).length ? out : undefined;
};

import { HTTP_STATUS } from "../config/constants";
import { PRICING, ATUSSA_FEE_EXPLAINER, activeModel } from "../helpers/pricing.helper";
import { ENV } from "../config/env";
import { PaymentMethod, ChargeModel } from "../models/payment.model";
import { buildPagination } from "../helpers/pagination.helper";
import { notificationService } from "../services/notification.service";
import {
  createPaymentIntent,
  getPaymentIntent,
  stripeConfigured,
  StripePaymentIntent,
  createCustomer,
  createSetupIntent,
  getSetupIntent,
  getPaymentMethod,
} from "../helpers/stripe.helper";
import { logger } from "../config/logger";
import mongoose from "mongoose";

const paymentRepo = new PaymentRepository();
const bookingRepo = new BookingRepository();
const itemRepo = new ItemRepository();
const userRepo = new UserRepository();

function getId(value: any): string {
  if (!value) return "";
  if (typeof value === "object" && value._id) return value._id.toString();
  return value.toString();
}

export class PaymentService {
  /**
   * Generates a Stripe PaymentIntent for an accepted booking with destination charge and application fee.
   */
  /**
   * What a client needs to initialise Stripe. The publishable key is not a secret — it is meant to
   * live in client code — so serving it keeps one source of truth and lets a test-to-live switch or
   * a key rotation happen without an app release.
   */
  getClientConfig() {
    return {
      publishableKey: ENV.STRIPE_PUBLISHABLE_KEY || null,
      paymentsEnabled: stripeConfigured() && Boolean(ENV.STRIPE_PUBLISHABLE_KEY),
      currency: "CAD",
      merchantCountryCode: "CA",
      mode: ENV.STRIPE_SECRET_KEY.startsWith("sk_live_") ? "live" : "test",
      // The rates, so a client can state them without hardcoding a second copy. The admin panel
      // showed an editable "platform fee 5%" from a literal in its own source, which was both
      // unsaveable and wrong. Served from the one place the numbers actually live.
      pricing: {
        /**
         * The app reads this to render its price breakdown, so it has to know which model is in
         * force. Under 2026-11 it must show the renter one number plus the tax line and nothing
         * else — no base price, no markup, no commission, no itemised fee.
         */
        model: activeModel(),
        ownerCommissionPercent: PRICING.OWNER_COMMISSION_PERCENT,
        renterMarkupPercent:
          activeModel() === "2026-11" ? PRICING.RENTER_MARKUP_PERCENT : undefined,
        showRenterBreakdown: activeModel() !== "2026-11",
        renterFeePercent: PRICING.RENTER_FEE_PERCENT,
        renterFeeMinimum: PRICING.RENTER_FEE_MINIMUM,
        taxes: PRICING.TAXES.map((t) => ({ code: t.code, label: t.label, rate: t.rate })),
        atussaFeeExplainer: activeModel() === "2026-11" ? "" : ATUSSA_FEE_EXPLAINER,
      },
    };
  }

  async createPaymentIntent(payerId: string, bookingId: string) {
    if (!stripeConfigured()) {
      throw new AppError(
        "Payment processing is not configured on this server yet",
        HTTP_STATUS.SERVICE_UNAVAILABLE
      );
    }

    const booking = await bookingRepo.findById(bookingId);
    if (!booking) throw new AppError("Booking not found", HTTP_STATUS.NOT_FOUND);

    if (getId(booking.renter) !== payerId) {
      throw new AppError("Only the renter can pay for this booking", HTTP_STATUS.FORBIDDEN);
    }

    if (booking.status !== "accepted") {
      throw new AppError(
        `Payment intent can only be created once the booking is accepted (this one is "${booking.status}")`,
        HTTP_STATUS.BAD_REQUEST
      );
    }

    const completed = await paymentRepo.findCompletedByBooking(bookingId);
    if (completed) {
      throw new AppError("Payment already recorded for this booking", HTTP_STATUS.CONFLICT);
    }

    const owner = await userRepo.findById(getId(booking.owner));
    if (!owner) throw new AppError("Listing owner not found", HTTP_STATUS.NOT_FOUND);

    const ownerStripeAccountId = owner.stripeAccount?.id;
    if (!ownerStripeAccountId) {
      throw new AppError(
        "The listing owner has not connected their Stripe payout account yet. The owner must complete payout setup before receiving payments.",
        HTTP_STATUS.BAD_REQUEST
      );
    }

    // Bookings priced before 2026-09-29 have no ownerPayout, and their total included a $100
    // security deposit — taking 85% of that would transfer the renter's deposit to the owner. Refuse
    // rather than move the wrong amount; the booking can be re-created at current pricing.
    if (booking.pricing.ownerPayout?.amount === undefined) {
      throw new AppError(
        "This booking was priced before the current commission model and cannot be charged. " +
          "Please cancel it and create a new booking.",
        HTTP_STATUS.BAD_REQUEST
      );
    }

    const totalAmountCents = Math.round(booking.pricing.totalAmount * 100);
    const ownerPayoutCents = Math.round(booking.pricing.ownerPayout.amount * 100);
    // Everything the renter pays that is not the owner's payout: commission, the Atussa Fee, and the
    // taxes Atussa remits. Matches the invariant asserted in pricing.helper.ts.
    const applicationFeeCents = Math.max(0, totalAmountCents - ownerPayoutCents);

    /**
     * Which charge model, and therefore when the owner is paid.
     *
     * `destination` is a destination charge: the owner's share leaves Atussa at capture, which is
     * what is live today and why owner cancellation has to reverse a transfer the owner may already
     * have withdrawn.
     *
     * `platform` charges Atussa's own balance and leaves the owner's share there until the
     * `release-owner-payouts` job moves it at the end of the rental — which is the client's
     * requirement, and what makes every refund path clean.
     *
     * The owner's Stripe account is still required under both. Under `platform` it is not needed
     * until the payout, but refusing here means an owner finds out before a renter has paid rather
     * than a day after the rental ended.
     */
    // Cast at the use site, like `activeModel()` does for PRICING_MODEL: ENV is a plain object
    // literal, so its string fields widen to `string`.
    const chargeModel = ENV.STRIPE_CHARGE_MODEL as ChargeModel;

    // If an existing pending payment has a client_secret, check if it's still usable
    let pending = await paymentRepo.findPendingByBooking(bookingId);
    let replacing: string | undefined;
    if (pending?.stripePaymentIntentId) {
      try {
        const existingIntent = await getPaymentIntent(pending.stripePaymentIntentId);

        // Already paid, or being paid: the row is only still "pending" because the webhook has not
        // landed yet. Creating another intent here is how a renter gets charged twice.
        if (existingIntent.status === "succeeded") {
          await this.handlePaymentIntentSucceeded(existingIntent);
          throw new AppError("Payment already recorded for this booking", HTTP_STATUS.CONFLICT);
        }
        if (existingIntent.status === "processing") {
          throw new AppError(
            "This payment is still being processed by Stripe. Please wait a moment and refresh.",
            HTTP_STATUS.CONFLICT
          );
        }

        /**
         * **An authorized hold is live, not dead.** This branch used to fall through to "replace
         * it", under a comment saying `requires_capture` was a state we did not use — true when it
         * was written and false from the day the deferred window shipped.
         *
         * The consequence was a second hold on the renter's card: they authorize, the confirm is
         * refused, the app still shows Pay Now, they tap again, and this created a brand new
         * intent while the first hold stayed on their card until it expired a week later.
         */
        if (existingIntent.status === "requires_capture") {
          await this.recordAuthorization(existingIntent, bookingId);
          return this.intentResponse(existingIntent, booking, bookingId);
        }

        // Still payable: hand back the same client secret rather than a second intent.
        if (
          ["requires_payment_method", "requires_confirmation", "requires_action"].includes(
            existingIntent.status
          )
        ) {
          return this.intentResponse(existingIntent, booking, bookingId);
        }

        // Dead (canceled, or a failed attempt): replace it, and remember which one, so the
        // idempotency key below differs from the attempt that produced it.
        replacing = existingIntent.id;
      } catch (err) {
        if (err instanceof AppError) throw err;
        // Stripe could not tell us about it (deleted test data, transient error): start fresh.
        replacing = pending.stripePaymentIntentId;
      }
    }

    /**
     * **When this money is actually taken** — section 0's three windows.
     *
     * Decided here, at the moment the intent is created, and the answer is **stored** on the row.
     * The capture job must never re-derive it: by the time a capture is due the booking is inside
     * 48 hours, so `chargeWindowFor` would call it `immediate` and the job would find nothing due.
     *
     * The listing is loaded for its coordinates, because the 48-hour boundary is measured on the
     * listing's own clock and not the server's. Reading `startDate` raw would move the boundary
     * five hours in Montreal and, across midnight, a whole day (DO-NOT #16).
     */
    const listing = await itemRepo.findById(getId(booking.item));

    /**
     * A customer, but only when this booking will actually need a deposit held.
     *
     * Creating one for every charge would make a Stripe customer for every renter whether or not a
     * deposit is ever involved — and of 28 listings only 3 carry an owner-set amount, so that would
     * be clutter at a third party for the overwhelming majority. `ownerSetAmount` is the test, not
     * a non-zero `depositAmount`, because a stored `0` is the schema default rather than a choice.
     *
     * Never fatal: a renter must not be unable to pay because Stripe would not make a customer.
     * Without one the card is simply not saved, and the deposit job reports the booking as having
     * no card to hold against rather than silently holding nothing.
     */
    let depositCustomerId: string | undefined;
    try {
      const d = depositFor(
        booking as never,
        (listing?.depositAmount as number | undefined) ?? null,
        (listing?.location as never) ?? null
      );
      if (d.ownerSetAmount) depositCustomerId = await this.ensureStripeCustomer(payerId);
    } catch (err) {
      logger.warn(
        `[payments] could not prepare a customer for the deposit on booking ${bookingId}: ` +
          `${err instanceof Error ? err.message : String(err)}`
      );
    }
    const charge = chargeWindowFor(
      booking as never,
      (listing?.location as never) ?? null
    );
    const deferred = isDeferredCharge(charge);

    const intent = await createPaymentIntent({
      amount: totalAmountCents,
      currency: "cad",
      /**
       * `manual` holds the card and takes nothing until the capture job runs. Only in the middle
       * window: inside 48 hours there is nothing to wait for, and beyond 7 days the hold would
       * expire before the capture, which is why `isDeferredCharge` is false for `save_card` until
       * a SetupIntent flow exists.
       */
      ...(deferred ? { captureMethod: "manual" as const } : {}),
      /**
       * **Save the card as part of paying**, so the security deposit can be held afterwards.
       *
       * A deposit is a hold placed once the rental is paid, and a hold needs a reusable payment
       * method. The only other source of one is the separate `SetupIntent` screen, which the app
       * has not built — so without this the deposit would wait on that screen even though the
       * renter has just paid successfully with a perfectly good card.
       *
       * Stripe presents the mandate text in its own payment sheet, so the renter's consent is
       * collected where it belongs rather than by us. The customer is created lazily here for the
       * same reason it is anywhere else: a row at Stripe for somebody who never rents is clutter.
       */
      customerId: depositCustomerId,
      ...(depositCustomerId ? { setupFutureUsage: "off_session" as const } : {}),
      // Both omitted under `platform`: naming a destination is what makes Stripe move the money at
      // capture, which is precisely what this model exists to avoid.
      ...(chargeModel === "destination"
        ? {
            destinationAccountId: ownerStripeAccountId,
            applicationFeeAmount: applicationFeeCents,
          }
        : {}),
      // Ties this charge to the transfer that will follow it, so the two are one story in Stripe's
      // dashboard rather than two unrelated rows.
      transferGroup: bookingId,
      metadata: {
        bookingId,
        payerId,
        ownerId: getId(booking.owner),
        chargeModel,
        ownerPayoutCents: String(ownerPayoutCents),
      },
      // Keyed per attempt: a plain booking+amount key would, after an intent was canceled, replay
      // Stripe's original response for 24h and hand the renter back the dead intent forever.
      idempotencyKey: `pi-${bookingId}-${totalAmountCents}-${replacing ?? "first"}`,
    });

    /**
     * `chargeModel` is recorded on the row, not inferred later from the environment variable.
     *
     * The variable can be flipped between a charge and its payout, and a row that read it at payout
     * time would then either pay an owner who was already paid at capture, or never pay one who was
     * not. What charged this money is a fact about this payment.
     */
    /**
     * The capture deadline goes on the row for the deferred window, and is **cleared** otherwise.
     *
     * Clearing matters on the `pending` branch: a renter whose first attempt was made a week out
     * can come back to pay inside 48 hours, and the same row is reused. Leaving a stale
     * `captureDueAt` on it would hand the capture job a charge that was already taken in full.
     */
    const captureFields = deferred
      ? { captureDueAt: charge.captureAt ?? undefined, captureError: undefined }
      : { captureDueAt: undefined, authorizedAt: undefined, captureError: undefined };

    if (pending) {
      pending = (await paymentRepo.updateStatus(pending._id.toString(), "pending", {
        stripePaymentIntentId: intent.id,
        stripeClientSecret: intent.client_secret,
        amount: booking.pricing.totalAmount,
        currency: "CAD",
        method: "credit_card",
        chargeModel,
        ...captureFields,
      })) as any;
    } else {
      pending = await paymentRepo.create({
        booking: new mongoose.Types.ObjectId(bookingId),
        payer: new mongoose.Types.ObjectId(payerId),
        payee: new mongoose.Types.ObjectId(getId(booking.owner)),
        amount: booking.pricing.totalAmount,
        currency: "CAD",
        method: "credit_card",
        status: "pending",
        stripePaymentIntentId: intent.id,
        stripeClientSecret: intent.client_secret,
        chargeModel,
        ...captureFields,
      });
    }

    /**
     * The window is reported to the client, because the renter has to be told which of the three
     * things is about to happen to their card. "You will be charged $132.22" and "we will hold
     * $132.22 and take it on 7 June" are different sentences, and only the app can say them.
     */
    return {
      clientSecret: intent.client_secret,
      paymentIntentId: intent.id,
      amount: booking.pricing.totalAmount,
      currency: "CAD",
      bookingId,
      chargeWindow: charge.window,
      capturesAt: deferred ? charge.captureAt : null,
      /** True when the card is only held now. False means the money is taken on confirmation. */
      authorizationOnly: deferred,
      /**
       * **Whether the money moves on confirmation, whatever `chargeWindow` says.**
       *
       * `save_card` means "save the card now, charge 48 hours before the rental" and today it does
       * not do that — saving a card is a `SetupIntent`, which needs an app screen that does not
       * exist, so the booking is charged at booking time instead. `charge-window.helper.ts` has
       * always computed `fellBackToImmediate` to record that, and this response never returned it.
       *
       * The result was the app team reading `chargeWindow: "save_card"` with
       * `authorizationOnly: false`, confirming, watching CA$132.22 leave immediately, and
       * reasonably filing it as a bug (their #6). The behaviour is intended; the silence was not.
       * A client should show "you will be charged now" whenever this is true, regardless of the
       * window's name.
       */
      fellBackToImmediate: charge.fellBackToImmediate,
      /** Why, in one sentence, so the app does not have to encode the reason. */
      fallbackReason: charge.fellBackToImmediate ? SAVE_CARD_FALLBACK_REASON : null,
    };
  }

  async recordPayment(
    payerId: string,
    data: {
      bookingId: string;
      paymentIntentId?: string;
      method?: PaymentMethod;
      paymentMethodId?: string;
      externalReference?: string;
    }
  ) {
    const booking = await bookingRepo.findById(data.bookingId);
    if (!booking) throw new AppError("Booking not found", HTTP_STATUS.NOT_FOUND);

    if (getId(booking.renter) !== payerId) {
      throw new AppError("Only the renter can record a payment", HTTP_STATUS.FORBIDDEN);
    }

    if (!["accepted", "active", "completed"].includes(booking.status)) {
      // Naming the current status matters: a client that pays straight after creating a booking hits
      // this every time, because a new booking is always "pending" until the owner accepts it.
      throw new AppError(
        `Payment can only be recorded once the booking is accepted (this one is "${booking.status}")`,
        HTTP_STATUS.BAD_REQUEST
      );
    }

    const existing = await paymentRepo.findCompletedByBooking(data.bookingId);
    if (existing) {
      /**
       * **The same intent twice is the normal case, not an error.**
       *
       * Our webhook usually lands before the app's confirming call: Stripe fires
       * `payment_intent.succeeded`, `handlePaymentIntentSucceeded` marks the booking paid, and the
       * app's `POST /payments` then arrived to a flat 409 — so the client had to special-case it and
       * show "already paid" instead of a success screen, on what is the *majority* path with a
       * webhook this fast. Reported by the app team on 2026-12-17 as their #4.
       *
       * So: the same `paymentIntentId` returns the payment that exists. A **different** intent
       * against a booking that is already paid is still a 409, and that distinction is the whole
       * point — one is a retry, the other is a second charge.
       */
      if (
        data.paymentIntentId &&
        existing.stripePaymentIntentId === data.paymentIntentId
      ) {
        logger.info("POST /payments replayed for an already-recorded intent; returning it", {
          bookingId: data.bookingId,
          intentId: data.paymentIntentId,
        });
        return existing;
      }
      throw new AppError(
        data.paymentIntentId
          ? "This booking has already been paid for with a different payment."
          : "Payment already recorded for this booking",
        HTTP_STATUS.CONFLICT
      );
    }

    let method = data.method;
    let savedMethodId: mongoose.Types.ObjectId | undefined;
    let stripePaymentIntentId = data.paymentIntentId;
    /** Kept past the verification block: the charge id on it is what a later transfer needs. */
    let verifiedIntent: StripePaymentIntent | undefined;

    if (data.paymentIntentId) {
      // Fail closed. Without a key this used to skip verification and write the payment as
      // completed on the client's word, which is exactly what naming an intent is supposed to prove.
      if (!stripeConfigured()) {
        throw new AppError(
          "Payment processing is not configured on this server yet",
          HTTP_STATUS.SERVICE_UNAVAILABLE
        );
      }
      verifiedIntent = await getPaymentIntent(data.paymentIntentId);

      /**
       * **`requires_capture` is a success, not a failure.** The card has been authorized and the
       * money is held; the capture happens later, 48 hours before the rental, in
       * `capture-due-payments`.
       *
       * Refusing it here made every booking in the middle charge window unpayable in practice: the
       * renter confirmed in Stripe's sheet, the hold went on their card, and the API answered
       * *"Stripe payment has not succeeded yet"*. The app shipped a workaround that reads this exact
       * 400 as success, which should now be removed.
       */
      if (verifiedIntent.status === "requires_capture") {
        if (
          verifiedIntent.metadata?.bookingId &&
          verifiedIntent.metadata.bookingId !== data.bookingId
        ) {
          throw new AppError("Payment intent does not belong to this booking", HTTP_STATUS.BAD_REQUEST);
        }
        return this.recordAuthorization(verifiedIntent, data.bookingId);
      }

      if (verifiedIntent.status !== "succeeded") {
        throw new AppError(
          `Stripe payment has not succeeded yet (status: "${verifiedIntent.status}")`,
          HTTP_STATUS.BAD_REQUEST
        );
      }
      if (
        verifiedIntent.metadata?.bookingId &&
        verifiedIntent.metadata.bookingId !== data.bookingId
      ) {
        throw new AppError("Payment intent does not belong to this booking", HTTP_STATUS.BAD_REQUEST);
      }
      method = method || "credit_card";
    }

    // A saved method pins down what was actually paid with; `method` alone only records a category.
    if (data.paymentMethodId) {
      const saved = await paymentRepo.findMethodById(data.paymentMethodId, payerId);
      if (!saved) throw new AppError("Payment method not found", HTTP_STATUS.NOT_FOUND);
      if (method && method !== saved.type) {
        throw new AppError(
          `method "${method}" does not match that payment method (${saved.type})`,
          HTTP_STATUS.BAD_REQUEST
        );
      }
      method = saved.type;
      savedMethodId = saved._id;
    }
    if (!method) {
      throw new AppError("Provide either method, paymentMethodId or paymentIntentId", HTTP_STATUS.BAD_REQUEST);
    }

    let payment;
    const pending =
      (stripePaymentIntentId && (await paymentRepo.findByPaymentIntentId(stripePaymentIntentId))) ||
      (await paymentRepo.findPendingByBooking(data.bookingId));

    try {
      if (pending) {
        payment = await paymentRepo.updateStatus(pending._id.toString(), "completed", {
          payer: new mongoose.Types.ObjectId(payerId),
          payee: new mongoose.Types.ObjectId(getId(booking.owner)),
          paymentMethod: savedMethodId,
          amount: booking.pricing.totalAmount,
          currency: "CAD",
          method,
          stripePaymentIntentId: stripePaymentIntentId || pending.stripePaymentIntentId,
          externalReference: data.externalReference || stripePaymentIntentId || pending.stripePaymentIntentId,
          ...(verifiedIntent?.latest_charge ? { stripeChargeId: verifiedIntent.latest_charge } : {}),
        });
      } else {
        payment = await paymentRepo.create({
          booking: new mongoose.Types.ObjectId(data.bookingId),
          payer: new mongoose.Types.ObjectId(payerId),
          payee: new mongoose.Types.ObjectId(getId(booking.owner)),
          paymentMethod: savedMethodId,
          amount: booking.pricing.totalAmount,
          currency: "CAD",
          method,
          status: "completed",
          stripePaymentIntentId,
          externalReference: data.externalReference || stripePaymentIntentId,
          ...(verifiedIntent?.latest_charge ? { stripeChargeId: verifiedIntent.latest_charge } : {}),
        });
      }
    } catch (err) {
      // Two requests can pass the check above at the same time; the unique partial index on
      // { booking, status: "completed" } is what actually stops the second row.
      if ((err as { code?: number }).code === 11000) {
        throw new AppError("Payment already recorded for this booking", HTTP_STATUS.CONFLICT);
      }
      throw err;
    }

    if (!payment) throw new AppError("Failed to record payment", HTTP_STATUS.INTERNAL_SERVER);

    // Mark the booking too. The webhook does this as well and the two agree, which is the point:
    // whichever arrives first, the booking stops offering Pay Now.
    await bookingRepo.setPaymentStatus(data.bookingId, "paid");

    // The ledger, after the money is confirmed and never before. The idempotency key is the intent,
    // so this path and the webhook below cannot both record the same charge.
    await recordMoneyEvent({
      bookingId: data.bookingId,
      paymentId: String(payment._id),
      type: "charge",
      amountCents: toCents(booking.pricing.totalAmount),
      balanceEffect: "in",
      breakdown: priceBreakdownCents(booking.pricing as Record<string, any>),
      actor: { kind: "renter", id: payerId },
      stripeId: stripePaymentIntentId,
      idempotencyKey: stripePaymentIntentId ? `charge-${stripePaymentIntentId}` : undefined,
    });

    notificationService
      .send({
        userId: getId(booking.owner),
        type: "payment_received",
        title: "Payment Received",
        body: `You received $${booking.pricing.totalAmount} CAD for your rental`,
        data: { bookingId: data.bookingId, paymentId: payment._id.toString() },
      })
      .catch(() => {});

    // Return the same populated shape the GET endpoints return
    return (await paymentRepo.findById(payment._id.toString())) ?? payment;
  }

  /**
   * The `create-intent` response, built in **one place** so a reused intent and a fresh one cannot
   * describe themselves differently.
   *
   * They did. The fresh path returned `chargeWindow`, `capturesAt` and `authorizationOnly`; the
   * reuse path returned five fields and none of those three. A renter who closed the payment sheet
   * and came back got a response that no longer said whether their card was about to be held or
   * charged — reported by the app team on 2026-12-17 as their #5.
   *
   * **The window is read off the intent, not recomputed.** `chargeWindowFor` answers "what would we
   * decide for this booking *now*", and by the time somebody reopens the sheet the rental may be
   * inside 48 hours, so recomputing would call a live hold `immediate` and tell the renter they are
   * about to be charged when in fact a hold already exists. `capture_method === "manual"` is what
   * Stripe actually holds, and the stored `captureDueAt` is the promise that was made.
   */
  private async intentResponse(
    intent: StripePaymentIntent,
    booking: { pricing: { totalAmount: number } },
    bookingId: string
  ) {
    const held =
      (intent as unknown as { capture_method?: string }).capture_method === "manual";
    const row = await paymentRepo.findByPaymentIntentId(intent.id);

    return {
      clientSecret: intent.client_secret,
      paymentIntentId: intent.id,
      amount: booking.pricing.totalAmount,
      currency: "CAD",
      bookingId,
      /**
       * **The canonical `ChargeWindow` vocabulary**, not a synonym.
       *
       * This returned `"deferred"` while the fresh path returned `"authorize_then_capture"` for the
       * same kind of hold, so one endpoint described one thing two ways depending on whether the
       * intent was new. The app team spotted it and noted that nothing broke only because they read
       * `authorizationOnly` instead --- which is luck, not design.
       *
       * On a **reuse** the window describes what the existing intent will now do, read off
       * `capture_method`. A `save_card` booking that fell back to charging at booking time therefore
       * reports `immediate` here, which is the honest answer: that is what happens to the money.
       * `fellBackToImmediate` on the original response is where the naming of the window it *would*
       * have had lives.
       */
      chargeWindow: held ? "authorize_then_capture" : "immediate",
      capturesAt: row?.captureDueAt ?? null,
      authorizationOnly: held,
      /** True once the renter has confirmed and the hold is live, so the app can stop offering Pay Now. */
      alreadyAuthorized: intent.status === "requires_capture",
    };
  }

  /**
   * Record a successful **authorization** — the card is held, nothing is taken.
   *
   * Separate from `handlePaymentIntentSucceeded` because the two are different events with
   * different consequences: that one means money moved and an owner is owed it, this one means
   * credit is reserved and the capture job will take it 48 hours before the rental. Collapsing them
   * would make a held booking payout-eligible.
   *
   * Idempotent: a second call with the same intent finds the row already `authorized` and returns
   * it, so the app retrying after a dropped connection cannot create a second payment.
   */
  private async recordAuthorization(intent: StripePaymentIntent, bookingId: string) {
    const existing = await paymentRepo.findByPaymentIntentId(intent.id);
    if (existing && ["authorized", "completed"].includes(existing.status)) {
      return existing;
    }

    const pending = existing ?? (await paymentRepo.findPendingByBooking(bookingId));
    if (!pending) {
      throw new AppError(
        "No pending payment exists for this booking. Create the payment intent first.",
        HTTP_STATUS.BAD_REQUEST
      );
    }

    const updated = await paymentRepo.updateStatus(pending._id.toString(), "authorized", {
      stripePaymentIntentId: intent.id,
      externalReference: intent.id,
      authorizedAt: new Date(),
      ...((intent as unknown as { payment_method?: string }).payment_method
        ? {
            stripePaymentMethodId: (intent as unknown as { payment_method?: string })
              .payment_method,
          }
        : {}),
    });

    /**
     * **`authorized`, not `paid`.** The money has not moved, so an owner must not be paid out
     * against it and a refund cannot be issued from it — an uncaptured hold is cancelled. But it is
     * emphatically not `unpaid` either: the app was offering Pay Now on a booking whose card was
     * already held, and a second tap started a second hold.
     */
    await bookingRepo.setPaymentStatus(bookingId, "authorized");

    logger.info("Card authorized; capture deferred", {
      bookingId,
      intentId: intent.id,
      captureDueAt: pending.captureDueAt,
    });

    return updated;
  }

  async handlePaymentIntentSucceeded(intent: StripePaymentIntent): Promise<boolean> {
    const bookingId = intent.metadata?.bookingId;
    let payment = await paymentRepo.findByPaymentIntentId(intent.id);
    if (!payment && bookingId) {
      payment = await paymentRepo.findPendingByBooking(bookingId);
    }

    if (payment) {
      if (payment.status === "completed") return true;
      await paymentRepo.updateStatus(payment._id.toString(), "completed", {
        stripePaymentIntentId: intent.id,
        externalReference: intent.id,
        ...(intent.latest_charge ? { stripeChargeId: intent.latest_charge } : {}),
        /**
         * The card this was paid with, kept so the **security deposit** can be held against it.
         *
         * Only present when the charge carried `setup_future_usage`, which it does when the listing
         * has a deposit. Stored even though `SavedPaymentMethod` may also gain a row: this is the
         * card *this renter used for this booking*, which is the one a deposit should be held on
         * rather than whichever card happens to be their default.
         */
        ...((intent as unknown as { payment_method?: string }).payment_method
          ? {
              stripePaymentMethodId: (intent as unknown as { payment_method?: string })
                .payment_method,
            }
          : {}),
      });

      // The booking has to carry this too, or a client cannot tell a paid booking from an unpaid one
      // and keeps offering "Pay Now" after a successful charge.
      await bookingRepo.setPaymentStatus(getId(payment.booking), "paid");

      notificationService
        .send({
          userId: getId(payment.payee),
          type: "payment_received",
          title: "Payment Received",
          body: `You received $${payment.amount} CAD for your rental`,
          data: { bookingId: getId(payment.booking), paymentId: payment._id.toString() },
        })
        .catch(() => {});

      logger.info("Payment completed via Stripe webhook", {
        paymentId: payment._id.toString(),
        intentId: intent.id,
        bookingId: getId(payment.booking),
      });
      return true;
    }

    if (bookingId) {
      const booking = await bookingRepo.findById(bookingId);
      if (booking) {
        try {
          const created = await paymentRepo.create({
            booking: new mongoose.Types.ObjectId(bookingId),
            payer: new mongoose.Types.ObjectId(getId(booking.renter)),
            payee: new mongoose.Types.ObjectId(getId(booking.owner)),
            amount: booking.pricing.totalAmount,
            currency: "CAD",
            method: "credit_card",
            status: "completed",
            stripePaymentIntentId: intent.id,
            externalReference: intent.id,
            // The charge model came from the intent's own metadata, so a webhook that creates the
            // row from scratch still records which model charged it. Without this the payout job
            // would read it as a destination charge and never pay the owner.
            ...(intent.metadata?.chargeModel === "platform"
              ? { chargeModel: "platform" as const }
              : {}),
            ...(intent.latest_charge ? { stripeChargeId: intent.latest_charge } : {}),
          });

          await bookingRepo.setPaymentStatus(bookingId, "paid");

          // Same key as the direct path above, so a webhook arriving after it is a no-op here.
          await recordMoneyEvent({
            bookingId,
            paymentId: String(created._id),
            type: "charge",
            amountCents: toCents(booking.pricing.totalAmount),
            balanceEffect: "in",
            breakdown: priceBreakdownCents(booking.pricing as Record<string, any>),
            actor: { kind: "webhook" },
            stripeId: intent.id,
            idempotencyKey: `charge-${intent.id}`,
          });

          notificationService
            .send({
              userId: getId(booking.owner),
              type: "payment_received",
              title: "Payment Received",
              body: `You received $${booking.pricing.totalAmount} CAD for your rental`,
              data: { bookingId, paymentId: created._id.toString() },
            })
            .catch(() => {});

          logger.info("Payment created and completed via Stripe webhook", {
            paymentId: created._id.toString(),
            intentId: intent.id,
            bookingId,
          });
          return true;
        } catch (err) {
          logger.error("Failed to create payment from Stripe webhook", { err, intentId: intent.id });
        }
      }
    }

    return false;
  }

  async handlePaymentIntentFailed(intent: StripePaymentIntent): Promise<boolean> {
    const payment = await paymentRepo.findByPaymentIntentId(intent.id);
    if (payment && payment.status !== "completed") {
      await paymentRepo.updateStatus(payment._id.toString(), "failed", {
        stripePaymentIntentId: intent.id,
      });
      // "failed" rather than back to "unpaid": the renter should see that an attempt was made and
      // did not go through, and Pay Now stays available either way.
      await bookingRepo.setPaymentStatus(getId(payment.booking), "failed");

      // Recorded even though nothing moved: a failed charge is part of the story of a booking, and
      // balanceEffect "none" keeps it out of any total.
      await recordMoneyEvent({
        bookingId: getId(payment.booking),
        paymentId: String(payment._id),
        type: "charge_failed",
        amountCents: toCents(payment.amount),
        balanceEffect: "none",
        actor: { kind: "webhook" },
        stripeId: intent.id,
        idempotencyKey: `charge-failed-${intent.id}`,
      });
      logger.warn("Payment marked failed via Stripe webhook", {
        paymentId: payment._id.toString(),
        intentId: intent.id,
      });
      return true;
    }
    return false;
  }

  /** role: money out ("payer", the default), money in ("payee"), or both ("all"). */
  async getMyTransactions(
    userId: string,
    page = 1,
    limit = 10,
    role: "payer" | "payee" | "all" = "payer"
  ) {
    const { payments, total } = await paymentRepo.findForUser(userId, role, page, limit);
    return { payments, pagination: buildPagination(total, page, limit) };
  }

  async getPaymentById(paymentId: string, userId: string) {
    const payment = await paymentRepo.findById(paymentId);
    if (!payment) throw new AppError("Payment not found", HTTP_STATUS.NOT_FOUND);

    const isParty =
      getId(payment.payer) === userId ||
      getId(payment.payee) === userId;
    if (!isParty) throw new AppError("Access denied", HTTP_STATUS.FORBIDDEN);

    return payment;
  }

  /**
   * The renter's Stripe Customer, created on first need.
   *
   * Lazy rather than at sign-up: a customer row at Stripe for every one of 39 accounts, most of
   * whom never rent anything, is clutter at a third party we would then have to keep in step.
   *
   * **Keyed idempotently on the user id**, so two taps on "save a card" cannot leave one person
   * with two customers — which would quietly split their saved cards into two sets, one of which
   * the charge path would never find.
   */
  private async ensureStripeCustomer(userId: string): Promise<string> {
    const user = await userRepo.findById(userId);
    if (!user) throw new AppError("User not found", HTTP_STATUS.NOT_FOUND);
    if (user.stripeCustomerId) return user.stripeCustomerId;

    const customer = await createCustomer({ email: user.email, userId });
    await userRepo.updateById(userId, { stripeCustomerId: customer.id } as never);
    return customer.id;
  }

  /**
   * Starts saving a card, for a booking too far out to hold — section 0's third window.
   *
   * Returns a `SetupIntent` client secret. The app confirms it with Stripe's SDK, Stripe keeps the
   * card, and `setup_intent.succeeded` arrives by webhook with the payment method id — which is the
   * first thing in this codebase that makes a "saved card" chargeable rather than decorative.
   *
   * **Nothing is charged here**, and the distinction matters to the renter: they are agreeing to be
   * charged 48 hours before their rental, not now.
   */
  async createCardSetupIntent(userId: string, bookingId?: string) {
    if (!stripeConfigured()) {
      throw new AppError(
        "Payment processing is not configured on this server yet",
        HTTP_STATUS.SERVICE_UNAVAILABLE
      );
    }

    const customerId = await this.ensureStripeCustomer(userId);
    const intent = await createSetupIntent({
      customerId,
      metadata: { userId, ...(bookingId ? { bookingId } : {}) },
      // Per user and booking: a renter re-opening the screen should get the same intent back rather
      // than leaving a trail of abandoned ones at Stripe.
      idempotencyKey: `si-${userId}-${bookingId ?? "standalone"}`,
    });

    return {
      clientSecret: intent.client_secret,
      setupIntentId: intent.id,
      customerId,
      /** Nothing has been charged. The app must say so, or a renter will think it has. */
      chargedNow: false,
    };
  }

  /**
   * Records a card Stripe has just saved. Called from the `setup_intent.succeeded` webhook.
   *
   * Idempotent on the Stripe payment method id, because a replayed webhook must not give somebody
   * the same card twice — and Stripe replays. Returns false when there was nothing to record, so
   * the webhook can answer 200 either way rather than inviting a retry loop.
   */
  async recordSavedCard(setupIntentId: string): Promise<boolean> {
    if (!stripeConfigured()) return false;

    const intent = await getSetupIntent(setupIntentId);
    const userId = intent.metadata?.userId;
    const methodId = intent.payment_method;
    if (intent.status !== "succeeded" || !userId || !methodId) return false;

    const existing = await paymentRepo.findMethodByStripeId(methodId);
    if (existing) return false;

    /**
     * The card's own details are **read from Stripe**, not taken from the client. The old
     * `savePaymentMethod` trusted whatever the app sent for `last4` and `brand`, which is how a
     * saved card came to be a label rather than a card.
     */
    const method = await getPaymentMethod(methodId);
    const card = method.card;

    await paymentRepo.saveMethod({
      user: new mongoose.Types.ObjectId(userId),
      type: "credit_card",
      label: card ? `${card.brand ?? "Card"} •••• ${card.last4 ?? ""}`.trim() : "Saved card",
      stripePaymentMethodId: methodId,
      ...(card
        ? {
            card: {
              last4: String(card.last4 ?? ""),
              brand: String(card.brand ?? ""),
              expiryMonth: Number(card.exp_month ?? 0),
              expiryYear: Number(card.exp_year ?? 0),
            },
          }
        : {}),
    } as never);
    return true;
  }

  async savePaymentMethod(
    userId: string,
    data: {
      type: PaymentMethod;
      label: string;
      isDefault: boolean;
      card?: {
        last4: string;
        brand: string;
        expiryMonth: number;
        expiryYear: number;
      };
    }
  ) {
    return paymentRepo.saveMethod({
      user: new mongoose.Types.ObjectId(userId),
      ...data,
    });
  }

  async getMyPaymentMethods(userId: string) {
    return paymentRepo.getMethodsByUser(userId);
  }

  /** Returns what is left, so a picker can refresh without a second request. */
  async deletePaymentMethod(methodId: string, userId: string) {
    const { deleted } = await paymentRepo.deleteMethod(methodId, userId);
    // Without this, deleting someone else's id — or a typo — answered 200 having done nothing.
    if (!deleted) throw new AppError("Payment method not found", HTTP_STATUS.NOT_FOUND);
    return paymentRepo.getMethodsByUser(userId);
  }

  async setDefaultPaymentMethod(methodId: string, userId: string) {
    const updated = await paymentRepo.setDefaultMethod(methodId, userId);
    if (!updated) throw new AppError("Payment method not found", HTTP_STATUS.NOT_FOUND);
    return updated;
  }
}

export const paymentService = new PaymentService();