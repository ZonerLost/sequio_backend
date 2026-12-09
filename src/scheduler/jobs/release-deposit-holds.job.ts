import { BookingModel, LIVE_BOOKING_STATUSES } from "../../models/booking.model";
import { DisputeModel } from "../../models/dispute.model";
import { ItemModel } from "../../models/item.model";
import { cancelPaymentIntent, stripeConfigured } from "../../helpers/stripe.helper";
import { recordMoneyEvent } from "../../helpers/money-event.helper";
import { notifyDepositReleased } from "../../helpers/notification.triggers";
import { logger } from "../../config/logger";
import { ScheduledJob, JobResult } from "../scheduler";

/**
 * Releases the security-deposit hold when nothing was claimed against it — section 2.
 *
 * **This is the half the renter feels.** Without it a hold sits on their card until the bank quietly
 * drops it a week later, and from their side that is indistinguishable from Atussa keeping their
 * money. Releasing explicitly frees it the moment the claim window closes.
 *
 * ## What stops a release
 *
 * **An open dispute**, which is where claims live. The client confirmed on 2026-12-09 that the
 * damage and problem claims process is part of the existing Disputes section rather than a second
 * system, so a dispute on the booking in any un-resolved state is exactly "something was claimed".
 * Releasing a hold while a claim is live would settle the case in the renter's favour by default,
 * before anybody decided anything.
 *
 * Statuses that block are `open` and `under_review`. A resolved or closed dispute does not: the
 * decision has been made, and whatever it was, the deposit is not waiting on it any more.
 *
 * ## Two moments, not one
 *
 * - **At `holdUntil`** — the rental's end plus the 3-day claim window — for a rental that ran its
 *   course. That is the spec.
 * - **Immediately, when the booking is cancelled.** A hold placed before a cancellation has nothing
 *   left to secure, and making a renter wait out a claim window for a rental that never happened is
 *   indefensible. This is not in their §2; it is the obvious consequence of placing holds at all.
 */

/** Dispute states that mean a claim is live and the deposit must stay held. */
const BLOCKING_DISPUTE_STATUSES = ["open", "under_review"];

const releaseDepositHolds = async (): Promise<JobResult> => {
  if (!stripeConfigured()) return { skipped: "stripe_not_configured" };

  const now = new Date();
  const counts = {
    due: 0,
    released: 0,
    releasedCents: 0,
    heldByDispute: 0,
    cancelledEarly: 0,
    stripeRefused: 0,
    noIntent: 0,
  };

  /**
   * Two sets, deliberately separate rather than one `$or`.
   *
   * A cancelled booking releases **now**; a live one waits for its window. Collapsing them into one
   * query would hide which reason applied, and the counters are the only visibility a scheduled job
   * has. Both require `status: "authorized"` — that is the state about to change, which is the rule
   * every job here follows.
   */
  const dueByWindow = await BookingModel.find({
    "depositHold.status": "authorized",
    "depositHold.holdUntil": { $lte: now },
  })
    .select("item renter depositHold status")
    .limit(200)
    .lean();

  const cancelledWithHold = await BookingModel.find({
    "depositHold.status": "authorized",
    status: { $nin: LIVE_BOOKING_STATUSES },
    "depositHold.holdUntil": { $gt: now },
  })
    .select("item renter depositHold status")
    .limit(200)
    .lean();

  const candidates = [
    ...dueByWindow.map((b) => ({ booking: b, early: false })),
    ...cancelledWithHold.map((b) => ({ booking: b, early: true })),
  ];
  counts.due = candidates.length;

  for (const { booking, early } of candidates) {
    const id = String(booking._id);
    const hold = booking.depositHold;
    if (!hold) continue;

    try {
      /**
       * A live claim keeps the hold. Checked per booking rather than pre-filtered, because the
       * answer has to be fresh: a dispute opened in the minutes since the query would otherwise
       * have its evidence released from under it.
       */
      const blocking = await DisputeModel.countDocuments({
        booking: booking._id,
        status: { $in: BLOCKING_DISPUTE_STATUSES },
      });
      if (blocking > 0) {
        counts.heldByDispute += 1;
        continue;
      }

      if (!hold.intentId) {
        /**
         * Authorized with no intent id is a state that should not exist, so it is recorded rather
         * than quietly marked released: a hold nobody can find is worse than a hold that is late.
         */
        await BookingModel.updateOne(
          { _id: booking._id, "depositHold.status": "authorized" },
          {
            $set: {
              "depositHold.status": "failed",
              "depositHold.lastError": "authorized but no intent id — cannot release",
            },
          }
        );
        counts.noIntent += 1;
        continue;
      }

      /**
       * Claim the row **before** calling Stripe, so two ticks cannot both try to cancel one
       * authorization. The filter requires it to still be `authorized`; the loser finds nothing.
       */
      const claimed = await BookingModel.findOneAndUpdate(
        { _id: booking._id, "depositHold.status": "authorized" },
        { $set: { "depositHold.status": "released", "depositHold.releasedAt": now } },
        { new: true }
      ).lean();
      if (!claimed) continue;

      try {
        await cancelPaymentIntent(hold.intentId, "abandoned");
      } catch (err) {
        /**
         * Stripe refusing the cancel is **not** a reason to keep the booking's hold marked live. The
         * commonest cause is an authorization that has already lapsed on its own, which is the same
         * outcome the renter wanted. Recorded so a genuinely stuck hold is visible, and the row
         * stays `released` because that is what is true of it.
         */
        counts.stripeRefused += 1;
        await BookingModel.updateOne(
          { _id: booking._id },
          {
            $set: {
              "depositHold.lastError": `release refused by Stripe: ${
                err instanceof Error ? err.message : String(err)
              }`.slice(0, 300),
            },
          }
        );
        logger.error(`[release-deposit-holds] Stripe refused the release on booking ${id}`);
      }

      await recordMoneyEvent({
        bookingId: booking._id,
        type: "deposit_released",
        // A hold reserved credit and moved nothing; releasing it moves nothing either.
        balanceEffect: "none",
        amountCents: hold.amountCents ?? 0,
        currency: "CAD",
        actor: { kind: "system" },
        stripeId: hold.intentId,
        idempotencyKey: `deposit-release-${id}`,
        reason: early
          ? "Security deposit released — booking cancelled"
          : "Security deposit released — claim window closed with no claim",
      });

      const item = await ItemModel.findById(booking.item).select("title").lean();
      notifyDepositReleased(
        String(booking.renter),
        item?.title ?? "your rental",
        hold.amountCents ?? 0,
        id
      ).catch(() => {});

      counts.released += 1;
      counts.releasedCents += hold.amountCents ?? 0;
      if (early) counts.cancelledEarly += 1;
    } catch (err) {
      // One booking failing must not strand the rest.
      logger.error(
        `[release-deposit-holds] could not release the hold on booking ${id}: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  return counts;
};

export const releaseDepositHoldsJob: ScheduledJob = {
  name: "release-deposit-holds",
  /**
   * Every 15 minutes. The window is three days, so this is the resolution of "released promptly"
   * and it errs on the renter's side by at most a quarter of an hour.
   */
  everyMs: 15 * 60 * 1000,
  leaseMs: 10 * 60 * 1000,
  run: releaseDepositHolds,
};
