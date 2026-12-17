import { PaymentModel } from "../../models/payment.model";
import { BookingModel, LIVE_BOOKING_STATUSES } from "../../models/booking.model";
import { ItemModel } from "../../models/item.model";
import { cancelPaymentIntent, stripeConfigured } from "../../helpers/stripe.helper";
import { notifyBookingCancelledUnpaid } from "../../helpers/notification.triggers";
import { logger } from "../../config/logger";
import { ScheduledJob, JobResult } from "../scheduler";

/**
 * Cancels a booking whose renter never fixed a declined card.
 *
 * Section 0, the half of the charge-window work that is easiest to leave out: *"tell the renter,
 * give them 24 hours, then cancel with no penalty to the owner."* `capture-due-payments` does the
 * telling and starts the clock; this ends it.
 *
 * ## This job cancels bookings, so read what it refuses first
 *
 * It is the only job here that ends something somebody was expecting, which is why the guards
 * matter more than the action:
 *
 * - **Only a booking whose grace has actually run out.** `captureGraceUntil` is set once, on the
 *   first decline, and never moved forward — otherwise a retry every 15 minutes would keep pushing
 *   the deadline and nothing would ever expire.
 * - **Only while the payment is still unpaid.** A renter who pays by another route between the
 *   decline and the deadline keeps their booking; the filter is on the state about to change, like
 *   every job here.
 * - **Only a booking that is still live.** One already cancelled or completed is left alone.
 * - **The hold is released before the booking is closed**, so the renter's money stops being held
 *   by us whatever else happens afterwards. If Stripe refuses the release the cancellation still
 *   proceeds — the authorization expires on its own in a few days, and leaving the booking live
 *   because of it would hold the owner's dates for a rental nobody is paying for.
 *
 * ## No penalty to the owner, and that is structural
 *
 * No strike, no `OwnerCancellation` row, nothing on the owner's record. The owner did not choose
 * this and gave no reason, so writing a row with a reason nobody supplied — and then having to
 * remember it must not count — is the trap that produced the `settlement` payout bug. The absence
 * of the row is what makes "no penalty" true by construction rather than by a flag somebody can
 * forget. Same reasoning as the suspension sweep, which cancels an owner's future bookings and
 * deliberately writes no cancellation rows for them.
 *
 * The owner is told, and told explicitly that it does not count against them: an owner who reads
 * "a booking was cancelled" and assumes it is a strike has been misinformed by us.
 */

/**
 * How long after the deadline a booking is still swept.
 *
 * Past this it is left for a human. A booking whose grace ran out three weeks ago has probably
 * already been dealt with some other way, and cancelling it silently now would surprise somebody.
 */
const SWEEP_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

const expireUnpaidCaptures = async (): Promise<JobResult> => {
  const now = new Date();
  const counts = {
    expired: 0,
    cancelled: 0,
    holdsReleased: 0,
    holdReleaseFailed: 0,
    alreadyPaid: 0,
    bookingNotLive: 0,
    stale: 0,
  };

  const due = await PaymentModel.find({
    captureGraceUntil: { $lte: now, $gte: new Date(now.getTime() - SWEEP_WINDOW_MS) },
    status: { $in: ["pending", "authorized"] },
    capturedAt: { $exists: false },
  })
    .select("booking payer payee stripePaymentIntentId captureGraceUntil")
    .limit(200)
    .lean();

  counts.expired = due.length;

  counts.stale = await PaymentModel.countDocuments({
    captureGraceUntil: { $lt: new Date(now.getTime() - SWEEP_WINDOW_MS) },
    status: { $in: ["pending", "authorized"] },
    capturedAt: { $exists: false },
  });

  for (const row of due) {
    try {
      /**
       * Claim the payment first, by moving it off `pending`. That is the idempotency filter for
       * this job — a second tick finds nothing, and a renter who pays in the same instant loses the
       * race rather than losing their booking, because `status: "pending"` is still required.
       */
      const claimed = await PaymentModel.findOneAndUpdate(
        { _id: row._id, status: { $in: ["pending", "authorized"] }, capturedAt: { $exists: false } },
        {
          $set: {
            status: "failed",
            captureError: "Cancelled: the card could not be charged within 24 hours",
          },
        },
        { new: true }
      ).lean();
      if (!claimed) {
        counts.alreadyPaid += 1;
        continue;
      }

      const booking = await BookingModel.findById(row.booking)
        .select("status item renter owner")
        .lean();
      if (!booking || !LIVE_BOOKING_STATUSES.includes(booking.status as never)) {
        // Already cancelled, declined or finished. The payment row is correctly marked failed and
        // there is nothing else to do.
        counts.bookingNotLive += 1;
        continue;
      }

      // Release the hold BEFORE closing the booking, so the renter's money stops being held by us
      // even if something below fails.
      if (row.stripePaymentIntentId && stripeConfigured()) {
        try {
          await cancelPaymentIntent(row.stripePaymentIntentId, "abandoned");
          counts.holdsReleased += 1;
        } catch (err) {
          /**
           * Not fatal, and not silent. The authorization lapses on its own within a few days; what
           * must not happen is the booking staying live because a release failed, which would hold
           * the owner's dates for a rental nobody is paying for.
           */
          counts.holdReleaseFailed += 1;
          logger.error(
            `[expire-unpaid-captures] could not release the hold on ${row.stripePaymentIntentId}: ` +
              `${err instanceof Error ? err.message : String(err)}`
          );
        }
      }

      await BookingModel.updateOne(
        { _id: row.booking },
        {
          $set: {
            status: "cancelled",
            paymentStatus: "failed",
            cancelReason:
              "[payment failed] The payment could not be taken within 24 hours of the reminder.",
            cancelledAt: new Date(),
          },
        }
      );
      counts.cancelled += 1;

      const item = await ItemModel.findById(booking.item).select("title").lean();
      notifyBookingCancelledUnpaid(
        String(booking.renter),
        String(booking.owner),
        item?.title ?? "the booking",
        String(row.booking)
      ).catch(() => {});
    } catch (err) {
      // One booking failing must not strand the rest, exactly like the suspension sweep.
      logger.error(
        `[expire-unpaid-captures] could not expire payment ${String(row._id)}: ` +
          `${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  return counts;
};

export const expireUnpaidCapturesJob: ScheduledJob = {
  name: "expire-unpaid-captures",
  /**
   * Every 30 minutes. The deadline is 24 hours, so the resolution of this sweep is the renter's
   * grace being 24h00 to 24h30 — which errs in their favour, which is the right direction for a job
   * that cancels things.
   */
  everyMs: 30 * 60 * 1000,
  leaseMs: 10 * 60 * 1000,
  run: expireUnpaidCaptures,
};
