import { BookingModel, LIVE_BOOKING_STATUSES } from "../../models/booking.model";
import { ItemModel } from "../../models/item.model";
import { UserModel } from "../../models/user.model";
import { PaymentModel } from "../../models/payment.model";
import { createPaymentIntent, stripeConfigured } from "../../helpers/stripe.helper";
import { depositFor } from "../../helpers/deposit.helper";
import { recordMoneyEvent } from "../../helpers/money-event.helper";
import { logger } from "../../config/logger";
import { ScheduledJob, JobResult } from "../scheduler";

/**
 * Places the security-deposit hold once a booking is paid — section 2.
 *
 * ## Why a job and not a call after each payment
 *
 * A booking becomes `paid` in **six** places: three in `payment.service.ts` and three in
 * `capture-due-payments`. Hanging the hold off each of them is the "second list of call sites to
 * keep in step" problem this codebase keeps running into — one that forgets is a rental with no
 * deposit behind it, and nothing would say so. A job filters on the state instead: paid, live, has a
 * deposit, no hold yet. That is idempotent by construction and retries a Stripe failure for free.
 *
 * The cost is up to fifteen minutes between payment and hold, which is the right trade: the
 * alternative is six places that must each remember.
 *
 * ## The hold is placed as late as it can be, and that is deliberate
 *
 * A card authorization is good for about 7 days and has to cover the rental plus a 3-day claim
 * window. Placing it at **booking** would mean a booking made a week ahead has a dead hold by the
 * time the rental starts. Placing it when the rental is **paid** — which for a deferred booking is
 * 48 hours before the start — is the latest moment that needs no new interaction from the renter,
 * and it maximises what one hold can cover.
 *
 * **The client did not specify the timing** (their §2 says only "authorize a hold valid until 3 days
 * after the end"), and `CLIENT_DOCS_REVIEW.md` lists authorize-at-handover as an open option. This
 * is our reading, and §2.3's warning is what covers the rentals it still cannot reach.
 *
 * ## It needs a card it is allowed to reuse
 *
 * A hold with nobody present needs a customer and a saved payment method. The rental charge now
 * carries `setup_future_usage: "off_session"` when the listing has a deposit, so paying saves the
 * card — otherwise a deposit would wait on the `SetupIntent` screen the app has not built, even
 * though the renter just paid successfully. A booking with no reusable card is **reported**, never
 * silently skipped: a rental that should be secured and is not is the thing an owner would want to
 * know about.
 */

/** Attempts before the job stops trying and leaves the row for a human. */
const MAX_ATTEMPTS = 5;

const placeDepositHolds = async (): Promise<JobResult> => {
  if (!stripeConfigured()) return { skipped: "stripe_not_configured" };

  const counts = {
    candidates: 0,
    placed: 0,
    placedCents: 0,
    noDeposit: 0,
    noCard: 0,
    declined: 0,
    tooLate: 0,
    givenUp: 0,
  };

  /**
   * Paid, still live, and no hold recorded yet. `depositHold` absent is the normal state for every
   * booking that predates section 2, which is all of them — so the filter is on absence rather than
   * on a status value nothing has ever written (DO-NOT #13).
   */
  const candidates = await BookingModel.find({
    paymentStatus: { $in: ["paid", "paid_out", "partially_refunded"] },
    status: { $in: LIVE_BOOKING_STATUSES },
    "depositHold.status": { $exists: false },
  })
    .select("item renter owner startDate endDate pickupTimeTo status")
    .limit(100)
    .lean();

  counts.candidates = candidates.length;

  for (const booking of candidates) {
    const id = String(booking._id);
    try {
      const item = await ItemModel.findById(booking.item)
        .select("depositAmount location title")
        .lean();
      const decision = depositFor(
        booking as never,
        (item?.depositAmount as number | undefined) ?? null,
        (item?.location as never) ?? null
      );

      if (!decision.ownerSetAmount || decision.holdCents <= 0) {
        /**
         * No deposit on this listing. Marked rather than left alone, so the job does not reconsider
         * the same booking every fifteen minutes for the rest of its life — and so a reader can tell
         * "no deposit was due" from "a deposit was due and never placed".
         */
        await BookingModel.updateOne(
          { _id: booking._id, "depositHold.status": { $exists: false } },
          { $set: { depositHold: { amountCents: 0, status: "released", releasedAt: new Date() } } }
        );
        counts.noDeposit += 1;
        continue;
      }

      // A hold that would already be expiring is not worth placing. The rental is nearly over and
      // the claim window is what it was for.
      if (decision.holdDaysNeeded <= 0) {
        await BookingModel.updateOne(
          { _id: booking._id, "depositHold.status": { $exists: false } },
          {
            $set: {
              depositHold: {
                amountCents: decision.holdCents,
                status: "failed",
                lastError: "too late to place a hold — the claim window has already passed",
                holdUntil: decision.holdUntil,
              },
            },
          }
        );
        counts.tooLate += 1;
        continue;
      }

      /**
       * Claim the row before Stripe is called, by writing the hold as `pending`. The filter requires
       * `depositHold` to still be absent, so two ticks cannot both authorize a card — the same
       * reasoning as `captureInitiatedAt`, where an attempt counter alone turned out not to be a
       * claim at all.
       */
      const claimed = await BookingModel.findOneAndUpdate(
        { _id: booking._id, "depositHold.status": { $exists: false } },
        {
          $set: {
            depositHold: {
              amountCents: decision.holdCents,
              status: "pending",
              holdUntil: decision.holdUntil,
              attempts: 1,
            },
          },
        },
        { new: true }
      ).lean();
      if (!claimed) continue;

      const renter = await UserModel.findById(booking.renter).select("stripeCustomerId").lean();
      /**
       * The card the rental was paid with, saved by `setup_future_usage`. Read from the payment row
       * rather than from the saved-methods collection, because that is the card this renter actually
       * used for this booking — and the rows in `SavedPaymentMethod` written the old way hold a
       * label and cannot be charged at all.
       */
      const payment = await PaymentModel.findOne({
        booking: booking._id,
        status: "completed",
      })
        .select("stripePaymentMethodId chargePaymentMethodId")
        .lean();
      const methodId =
        (payment as { stripePaymentMethodId?: string } | null)?.stripePaymentMethodId ??
        (payment as { chargePaymentMethodId?: string } | null)?.chargePaymentMethodId;

      if (!renter?.stripeCustomerId || !methodId) {
        await BookingModel.updateOne(
          { _id: booking._id },
          {
            $set: {
              "depositHold.status": "failed",
              "depositHold.lastError":
                "no reusable card — the rental was paid before deposits saved cards, or the renter has none",
            },
          }
        );
        counts.noCard += 1;
        continue;
      }

      const intent = await createPaymentIntent({
        amount: decision.holdCents,
        currency: "cad",
        customerId: renter.stripeCustomerId,
        paymentMethodId: methodId,
        offSession: true,
        confirm: true,
        // The whole point: authorize and take nothing. A capture happens only if a claim is settled.
        captureMethod: "manual",
        transferGroup: id,
        metadata: { bookingId: id, kind: "security_deposit" },
        // Keyed on the booking, so a retry replays rather than placing a second hold on the card.
        idempotencyKey: `deposit-${id}`,
      });

      if (intent.status !== "requires_capture") {
        // `requires_action` means the bank wants the cardholder, who is not here. Not a hold.
        throw new Error(`hold is ${intent.status}, not requires_capture`);
      }

      await BookingModel.updateOne(
        { _id: booking._id },
        {
          $set: {
            "depositHold.status": "authorized",
            "depositHold.intentId": intent.id,
            "depositHold.authorizedAt": new Date(),
          },
          $unset: { "depositHold.lastError": "" },
        }
      );

      /**
       * `balanceEffect: "none"` — a hold reserves credit and moves no money. Recording it as `in`
       * would make `bookingNetCents()` count a deposit as revenue, which is the exact reason that
       * field exists.
       */
      await recordMoneyEvent({
        bookingId: booking._id,
        type: "deposit_authorized",
        balanceEffect: "none",
        amountCents: decision.holdCents,
        currency: "CAD",
        actor: { kind: "system" },
        stripeId: intent.id,
        idempotencyKey: `deposit-hold-${id}`,
        reason: "Security deposit authorized (section 2)",
      });

      counts.placed += 1;
      counts.placedCents += decision.holdCents;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const row = await BookingModel.findById(booking._id).select("depositHold").lean();
      const attempts = (row?.depositHold?.attempts ?? 1) + 1;

      if (attempts > MAX_ATTEMPTS) {
        await BookingModel.updateOne(
          { _id: booking._id },
          {
            $set: {
              "depositHold.status": "failed",
              "depositHold.lastError": message.slice(0, 300),
              "depositHold.attempts": attempts,
            },
          }
        );
        counts.givenUp += 1;
      } else {
        /**
         * Hand the row back so the next tick retries: the status returns to absent by unsetting the
         * whole block, which is the only thing the candidate query looks at. Keeping a `pending`
         * row would make it invisible to both this job and the release job — a hold stuck in a
         * state nothing acts on.
         */
        await BookingModel.updateOne(
          { _id: booking._id },
          { $unset: { depositHold: "" } }
        );
        counts.declined += 1;
      }
      logger.error(`[place-deposit-holds] could not hold the deposit on booking ${id}: ${message}`);
    }
  }

  return counts;
};

export const placeDepositHoldsJob: ScheduledJob = {
  name: "place-deposit-holds",
  everyMs: 15 * 60 * 1000,
  leaseMs: 10 * 60 * 1000,
  run: placeDepositHolds,
};
