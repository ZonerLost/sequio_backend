import { PaymentModel } from "../../models/payment.model";
import { BookingModel } from "../../models/booking.model";
import {
  capturePaymentIntent,
  createPaymentIntent,
  getPaymentIntent,
  stripeConfigured,
} from "../../helpers/stripe.helper";
import { recordMoneyEvent } from "../../helpers/money-event.helper";
import { ItemModel } from "../../models/item.model";
import { UserModel } from "../../models/user.model";
import { notifyCaptureFailed, notifyPaymentCaptured } from "../../helpers/notification.triggers";
import { logger } from "../../config/logger";
import { ScheduledJob, JobResult } from "../scheduler";

/**
 * Takes the money on a deferred booking, 48 hours before the rental starts.
 *
 * Section 0's middle window authorizes the card when the booking is made and captures it at −48h.
 * This is the half that makes the hold safe to take: without it an authorization would sit on the
 * renter's card and expire, and the rental would start unpaid — worse than charging at booking,
 * which is what happened before.
 *
 * ## It reads the stored deadline and never re-derives the window
 *
 * By the time a capture is due the booking is inside 48 hours, so `chargeWindowFor` would call it
 * `immediate` and this job would find nothing to do. `captureDueAt` is written when the intent is
 * created and is the only input here. That is the opposite of how `advance-booking-states` works —
 * it recomputes the clock every tick — and the difference is worth knowing: that job asks "where is
 * this booking now", this one asks "what did we promise to do, and is it time".
 *
 * ## Claimed before Stripe is called
 *
 * `captureInitiatedAt` is the claim, and it has to be: **an increment is not a claim.** The first
 * version of this selected the row and bumped `captureAttempts` in one atomic `findOneAndUpdate`,
 * which looked like a claim and is not — two runs both match `status: "pending"`, both increment,
 * and both go on to capture. The suite caught it with two concurrent ticks reaching Stripe twice for
 * the same intent. The filter now requires the field to be unset, so exactly one writer wins, which
 * is the same pattern `release-owner-payouts` uses with `payoutInitiatedAt` and for the same reason.
 *
 * Two guards, not one: the atomic claim, and an idempotency key on the Stripe call keyed to the
 * intent so even a replay returns the original response instead of charging again.
 *
 * The claim is **released on failure**, which is what lets the next tick retry a card that might
 * work later. It is left in place on success, where `capturedAt` is the thing that stops a re-run.
 *
 * ## A due capture is never silently dropped
 *
 * Every outcome is counted, and the counts are the only visibility into a job that is quietly doing
 * nothing. `released: 0` on the payout job also means "every owner was refused", and the same trap
 * applies here: `captured: 0` could mean nothing was due or that every card declined. The two are
 * separate counters.
 */

/** How far past its deadline a capture is still attempted. */
const GRACE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Attempts before the job stops retrying and leaves it for the failure path.
 *
 * A card that has declined six times in a row is not going to work on the seventh, and a job that
 * retries forever hides the fact that somebody has to be told. Their §0 gives the renter 24 hours
 * to fix it, which at a 15-minute tick is far more than six attempts — the cap is about a card that
 * is genuinely dead, not about the deadline.
 */
const MAX_ATTEMPTS = 6;

/** Their §0: how long the renter has to fix a declined card before the booking is cancelled. */
export const GRACE_HOURS = 24;

/**
 * Tell the renter their held card was actually charged.
 *
 * The app team found no such notification for the 2026-12-21 capture and asked whether one was
 * meant to exist. It was not — and it is the one notification this flow most obviously needed: the
 * renter was last told their card was *held*, possibly a week earlier, and the money then leaves on
 * a schedule only this job can see.
 *
 * **`await`ed rather than fired and forgotten**, which is the opposite of DO-NOT #8 and correct for
 * the same reason `return-photo-reminder` does it: the scheduler already wraps this run, so a
 * rejection cannot reach `server.ts` and kill the process. The item lookup is one query on a path
 * that has just made several Stripe round trips.
 *
 * It never throws past itself. A notification failure must not turn a **successful capture** into an
 * error the next tick retries — a retry there is a second charge, which is far worse than a missing
 * message.
 */
const tellTheRenter = async (
  payer: unknown,
  itemId: unknown,
  cents: number,
  bookingId: unknown
): Promise<void> => {
  try {
    const item = await ItemModel.findById(itemId).select("title").lean();
    await notifyPaymentCaptured(
      String(payer),
      item?.title ?? "your booking",
      cents,
      String(bookingId)
    );
  } catch (err) {
    logger.error(
      `[capture-due-payments] captured but could not notify the renter for booking ${String(bookingId)}: ` +
        (err instanceof Error ? err.message : String(err))
    );
  }
};

const captureDuePayments = async (): Promise<JobResult> => {
  if (!stripeConfigured()) return { skipped: "stripe_not_configured" };

  const now = new Date();
  const counts = {
    due: 0,
    captured: 0,
    capturedCents: 0,
    alreadyCaptured: 0,
    alreadyClaimed: 0,
    graceStarted: 0,
    savedCardCharged: 0,
    declined: 0,
    expired: 0,
    bookingGone: 0,
    givenUp: 0,
    stale: 0,
  };

  /**
   * Due, still pending, and not yet taken.
   *
   * The status filter is doing real work here: a payment that has already completed — because the
   * renter paid by another route, or a webhook landed first — must not be captured again, and
   * filtering on the state about to change is the rule every job in this directory follows.
   *
   * **`authorized` has to be in this list.** It was added on 2026-12-17 so a held card stops
   * reading as unpaid, and a filter left at `pending` alone would have held the renter's money and
   * then never taken it — silently, because the job would simply report `due: 0`. Both values mean
   * exactly "not yet captured", which is the property this filter is actually testing; `completed`
   * is the one that must stay out.
   */
  const candidates = await PaymentModel.find({
    captureDueAt: { $lte: now, $gte: new Date(now.getTime() - GRACE_MS) },
    status: { $in: ["pending", "authorized"] },
    capturedAt: { $exists: false },
  })
    .select(
      "booking payer payee amount currency stripePaymentIntentId captureDueAt captureAttempts " +
        "chargeModel savedCardCharge chargePaymentMethodId"
    )
    .limit(200)
    .lean();

  counts.due = candidates.length;

  // Anything past the grace window is reported rather than attempted: a capture three weeks late is
  // a case for a human, and the authorization is long dead anyway.
  counts.stale = await PaymentModel.countDocuments({
    captureDueAt: { $lt: new Date(now.getTime() - GRACE_MS) },
    status: { $in: ["pending", "authorized"] },
    capturedAt: { $exists: false },
  });

  for (const row of candidates) {
    const id = String(row._id);

    if ((row.captureAttempts ?? 0) >= MAX_ATTEMPTS) {
      counts.givenUp += 1;
      continue;
    }

    const savedCard = Boolean(row.savedCardCharge);

    if (!row.stripePaymentIntentId && !savedCard) {
      // Nothing to capture and no stored card to charge: the row was never taken as far as an
      // intent. Not an error, but it must not be counted as a success either.
      counts.declined += 1;
      continue;
    }

    /**
     * Section 0's **third** window arrives here too, by a different route.
     *
     * A booking more than 7 days out could not be held — an authorization dies in about a week — so
     * its card was *saved* instead and there is no intent to capture. Those rows carry
     * `savedCardCharge: true`, and the work is to create a charge now against the stored card with
     * the renter not present, rather than to capture something already authorized.
     *
     * **An off-session decline is ordinary, not exceptional.** A card saved three weeks ago may have
     * expired or been replaced, and a bank may demand authentication nobody can give it — Stripe
     * answers `authentication_required`. That lands in the same `catch` as a declined capture and
     * starts the same 24-hour grace, which is exactly why that path was built first.
     */

    /**
     * The booking still has to want this money. A booking cancelled between the authorization and
     * the capture must not be charged — the cancellation path releases the hold, and if it has not
     * run yet, capturing here would take money for a rental nobody is having.
     */
    const booking = await BookingModel.findById(row.booking)
      .select("status paymentStatus item owner")
      .lean();
    if (!booking || booking.status === "cancelled" || booking.status === "declined") {
      counts.bookingGone += 1;
      continue;
    }
    const bookingItemId = booking.item;

    /**
     * Claim it. `captureInitiatedAt: null` in the **filter** is what makes this a claim rather than
     * a read — only one writer can match an unset field and set it, so two ticks cannot both reach
     * Stripe for the same row. An `$inc` alone would have let both through, which is exactly what
     * the first version did.
     */
    const claimed = await PaymentModel.findOneAndUpdate(
      {
        _id: row._id,
        status: { $in: ["pending", "authorized"] },
        capturedAt: { $exists: false },
        $or: [{ captureInitiatedAt: null }, { captureInitiatedAt: { $exists: false } }],
      },
      { $set: { captureInitiatedAt: new Date() }, $inc: { captureAttempts: 1 } },
      { new: true }
    ).lean();
    if (!claimed) {
      // Somebody else has it, or it is already taken. Either way this run must not touch it.
      counts.alreadyClaimed += 1;
      continue;
    }

    /** Hands the row back so a later tick can retry. Only ever called on a path that did not capture. */
    const releaseClaim = async () =>
      PaymentModel.updateOne({ _id: row._id }, { $set: { captureInitiatedAt: null } });

    /**
     * Section 0's **third** window arrives by a different route. A booking more than 7 days out
     * could not be held — an authorization dies in about a week — so its card was *saved* and there
     * is nothing to capture. The work here is to create a charge now, against the stored card, with
     * the renter not present.
     *
     * **An off-session decline is ordinary, not exceptional.** A card saved three weeks ago may have
     * expired or been replaced, and a bank may demand authentication nobody can give it: Stripe
     * answers `authentication_required`. That lands in the same `catch` as a declined capture and
     * starts the same 24-hour grace, which is why that path was built before this one.
     */
    if (savedCard) {
      try {
        const payer = await UserModel.findById(row.payer).select("stripeCustomerId").lean();
        const methodId = row.chargePaymentMethodId;
        if (!payer?.stripeCustomerId || !methodId) {
          await PaymentModel.updateOne(
            { _id: row._id },
            {
              $set: {
                captureError: "no saved card to charge",
                captureInitiatedAt: null,
              },
            }
          );
          counts.declined += 1;
          continue;
        }

        const charged = await createPaymentIntent({
          amount: Math.round((row.amount ?? 0) * 100),
          currency: String(row.currency ?? "cad").toLowerCase(),
          customerId: payer.stripeCustomerId,
          paymentMethodId: methodId,
          offSession: true,
          confirm: true,
          transferGroup: String(row.booking),
          metadata: {
            bookingId: String(row.booking),
            payerId: String(row.payer),
            chargeModel: String(row.chargeModel ?? "platform"),
            window: "save_card",
          },
          // Keyed on the row, not the attempt: a retry must replay rather than charge again.
          idempotencyKey: `offsession-${String(row._id)}`,
        });

        if (charged.status !== "succeeded") {
          /**
           * `requires_action` is the SCA case: the bank wants the cardholder to approve, and they
           * are not here. Recorded as a failure so the 24-hour grace starts and the renter is asked
           * to come back — treating it as a success would mark a booking paid that is not.
           */
          throw new Error(`off-session charge is ${charged.status}`);
        }

        const cents = Math.round((row.amount ?? 0) * 100);
        await PaymentModel.updateOne(
          { _id: row._id },
          {
            $set: {
              status: "completed",
              capturedAt: new Date(),
              stripePaymentIntentId: charged.id,
              stripeChargeId:
                (charged as unknown as { latest_charge?: string }).latest_charge ?? undefined,
            },
            $unset: { captureError: "" },
          }
        );
        await BookingModel.updateOne({ _id: row.booking }, { $set: { paymentStatus: "paid" } });
        await recordMoneyEvent({
          bookingId: row.booking,
          paymentId: row._id,
          type: "charge",
          balanceEffect: "in",
          amountCents: cents,
          currency: String(row.currency ?? "CAD"),
          component: "rental",
          actor: { kind: "system" },
          stripeId: charged.id,
          idempotencyKey: `offsession-${String(row._id)}`,
          reason: "Saved-card charge, 48h before the rental (section 0, third window)",
        });

        counts.captured += 1;
        counts.capturedCents += cents;
        counts.savedCardCharged += 1;
        await tellTheRenter(row.payer, bookingItemId, cents, row.booking);
        continue;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await PaymentModel.updateOne(
          { _id: row._id },
          { $set: { captureError: message.slice(0, 300), captureInitiatedAt: null } }
        );
        const started = await PaymentModel.updateOne(
          {
            _id: row._id,
            $or: [{ captureGraceUntil: null }, { captureGraceUntil: { $exists: false } }],
          },
          { $set: { captureGraceUntil: new Date(Date.now() + GRACE_HOURS * 3_600_000) } }
        );
        if (started.modifiedCount > 0) {
          counts.graceStarted += 1;
          const item = await ItemModel.findById(bookingItemId).select("title").lean();
          notifyCaptureFailed(
            String(row.payer),
            item?.title ?? "your booking",
            String(row.booking)
          ).catch(() => {});
        }
        logger.error(
          `[capture-due-payments] off-session charge failed for payment ${id}: ${message}`
        );
        counts.declined += 1;
        continue;
      }
    }

    try {
      const intent = await getPaymentIntent(row.stripePaymentIntentId as string);

      if (intent.status === "succeeded") {
        // Already taken — the capture landed and this process did not hear about it, or a webhook
        // did it first. Reconcile rather than charge again.
        await PaymentModel.updateOne(
          { _id: row._id },
          { $set: { status: "completed", capturedAt: new Date() }, $unset: { captureError: "" } }
        );
        await BookingModel.updateOne({ _id: row.booking }, { $set: { paymentStatus: "paid" } });
        counts.alreadyCaptured += 1;
        continue;
      }

      if (intent.status === "canceled") {
        // The hold expired or was released. There is nothing to capture and nothing to retry.
        await PaymentModel.updateOne(
          { _id: row._id },
          { $set: { status: "failed", captureError: "authorization expired or was released" } }
        );
        await BookingModel.updateOne({ _id: row.booking }, { $set: { paymentStatus: "failed" } });
        counts.expired += 1;
        continue;
      }

      if (intent.status !== "requires_capture") {
        /**
         * Not an authorization waiting to be taken. The commonest cause is a renter who never
         * confirmed, so the intent still says `requires_payment_method` — which is an unpaid
         * booking, not a failed capture, and belongs to the expiry path rather than here.
         */
        await PaymentModel.updateOne(
          { _id: row._id },
          {
            $set: {
              captureError: `not capturable: intent is ${intent.status}`,
              captureInitiatedAt: null,
            },
          }
        );
        counts.declined += 1;
        continue;
      }

      const captured = await capturePaymentIntent(row.stripePaymentIntentId as string);
      const cents = Math.round((row.amount ?? 0) * 100);

      await PaymentModel.updateOne(
        { _id: row._id },
        {
          $set: {
            status: "completed",
            capturedAt: new Date(),
            stripeChargeId:
              (captured as unknown as { latest_charge?: string }).latest_charge ?? undefined,
          },
          $unset: { captureError: "" },
        }
      );
      await BookingModel.updateOne({ _id: row.booking }, { $set: { paymentStatus: "paid" } });

      /**
       * The ledger row goes in **after** Stripe confirmed, never before: a row saying money moved
       * when it did not is worse than a missing row, because nothing contradicts it.
       * `recordMoneyEvent` never throws, so a ledger failure cannot turn a successful capture into
       * an error that gets retried into a second charge.
       */
      await recordMoneyEvent({
        bookingId: row.booking,
        paymentId: row._id,
        type: "charge",
        balanceEffect: "in",
        amountCents: cents,
        currency: String(row.currency ?? "CAD"),
        component: "rental",
        // The renter's card is charged, but nobody asked for it at this moment — the job did, on a
        // schedule. `system` is the honest actor; `renter` would imply they pressed something.
        actor: { kind: "system" },
        stripeId: row.stripePaymentIntentId,
        idempotencyKey: `capture-${row.stripePaymentIntentId}`,
        reason: "Deferred capture, 48h before the rental (section 0)",
      });

      counts.captured += 1;
      counts.capturedCents += cents;
      await tellTheRenter(row.payer, bookingItemId, cents, row.booking);
    } catch (err) {
      /**
       * A declined capture is the renter's card failing 48 hours before their rental. The error is
       * recorded and the next tick retries; their §0 then gives them 24 hours to fix it before the
       * booking is cancelled with no penalty to the owner. **That expiry is not built yet** — see
       * the note in `IMPLEMENTATION_PLAN.md` — so for now the failure is durable and visible rather
       * than acted on, which is the honest half.
       */
      const message = err instanceof Error ? err.message : String(err);
      await PaymentModel.updateOne(
        { _id: row._id },
        { $set: { captureError: message.slice(0, 300), captureInitiatedAt: null } }
      );

      /**
       * Start the renter's 24 hours, **once**.
       *
       * The filter requires `captureGraceUntil` to be unset, which is what makes "once" true rather
       * than intended: writing it on every failed attempt would push the deadline forward each tick
       * and the grace would never expire — a renter would hold an owner's dates indefinitely on a
       * card that does not work. `matchedCount` tells us whether this was the first decline, which
       * is also when the renter should be told; a message every 15 minutes is not more helpful.
       */
      const started = await PaymentModel.updateOne(
        {
          _id: row._id,
          $or: [{ captureGraceUntil: null }, { captureGraceUntil: { $exists: false } }],
        },
        { $set: { captureGraceUntil: new Date(Date.now() + GRACE_HOURS * 3_600_000) } }
      );
      if (started.modifiedCount > 0) {
        counts.graceStarted += 1;
        const item = await ItemModel.findById(bookingItemId).select("title").lean();
        notifyCaptureFailed(
          String(row.payer),
          item?.title ?? "your booking",
          String(row.booking)
        ).catch(() => {});
      }
      logger.error(
        `[capture-due-payments] capture failed for payment ${id} on booking ${String(row.booking)}: ${message}`
      );
      counts.declined += 1;
    }
  }

  return counts;
};

export const captureDuePaymentsJob: ScheduledJob = {
  name: "capture-due-payments",
  /**
   * Every 15 minutes, which is the real resolution of the −48h promise. A tighter tick buys nothing
   * — the renter cannot tell 48h00 from 48h15 — and each tick is a Stripe read per due row.
   */
  everyMs: 15 * 60 * 1000,
  /** Generous: a batch of 200 captures is 200 sequential Stripe round trips in the worst case. */
  leaseMs: 10 * 60 * 1000,
  run: captureDuePayments,
};
