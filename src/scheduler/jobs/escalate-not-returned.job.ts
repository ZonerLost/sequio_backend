import { BookingModel } from "../../models/booking.model";
import { ItemModel } from "../../models/item.model";
import { UserModel } from "../../models/user.model";
import { depositService } from "../../services/deposit.service";
import { lateFeeFor } from "../../helpers/late-fee.helper";
import { logger } from "../../config/logger";
import { ScheduledJob, JobResult } from "../scheduler";

/**
 * Twenty-four hours after an item was reported missing: block the renter and settle the deposit.
 *
 * Section 3: *"after 24 hours the renter's account is blocked, the deposit is captured and the case
 * is marked. Reversible if the item turns up."*
 *
 * ## This is the most consequential job in the scheduler
 *
 * It takes somebody's money and stops them using the product, on a timer, without a human looking.
 * So it does the smallest version of each that their brief asks for:
 *
 * - **Blocked from renting, not banned.** `rentingBlockedSince` rather than `isBanned`: §7.4 made
 *   closing an account a recorded human decision after a conversation, and this is neither. The
 *   block is an absence when lifted, so reversing it leaves no trace claiming they were blocked
 *   forever.
 * - **The deposit is settled for what the ladder says is owed**, capped by the hold, through the one
 *   service that may capture it. Not the whole hold — a renter two days late on a $25/day item owes
 *   two days, not the $200 their owner happened to ask for.
 * - **The case is marked, never deleted.** `escalatedAt` records that this ran, which is also the
 *   idempotency filter.
 *
 * ## What it refuses
 *
 * An item that turned up in the meantime (`resolvedAt` set) is skipped — the report may have been
 * resolved minutes before this tick, and blocking somebody over an item already back is the worst
 * outcome available here.
 */

const escalateNotReturned = async (): Promise<JobResult> => {
  const now = new Date();
  const counts = {
    due: 0,
    escalated: 0,
    blocked: 0,
    settledCents: 0,
    alreadyResolved: 0,
    noDeposit: 0,
    settlementFailed: 0,
  };

  const due = await BookingModel.find({
    "notReturned.escalatesAt": { $lte: now },
    "notReturned.escalatedAt": { $exists: false },
    "notReturned.resolvedAt": { $exists: false },
  })
    .select("renter item startDate endDate pickupTimeTo pricing depositHold notReturned")
    .limit(100)
    .lean();

  counts.due = due.length;

  for (const booking of due) {
    const id = String(booking._id);
    try {
      /**
       * Claim it by stamping `escalatedAt`, which is also what stops a second run. Checked in the
       * filter alongside `resolvedAt` still being absent, so an item that came back in the seconds
       * since the query is not escalated anyway.
       */
      const claimed = await BookingModel.findOneAndUpdate(
        {
          _id: booking._id,
          "notReturned.escalatedAt": { $exists: false },
          "notReturned.resolvedAt": { $exists: false },
        },
        { $set: { "notReturned.escalatedAt": now } },
        { new: true }
      ).lean();
      if (!claimed) {
        counts.alreadyResolved += 1;
        continue;
      }

      const item = await ItemModel.findById(booking.item).select("title location").lean();

      // Blocked from renting. A date, and an absence when lifted — never `isBanned`.
      await UserModel.updateOne(
        { _id: booking.renter },
        {
          $set: {
            rentingBlockedSince: now,
            rentingBlockedReason:
              `An item from a previous rental has not been returned` +
              `${item?.title ? ` ("${item.title}")` : ""}. Return it or contact support to lift this.`,
          },
        }
      );
      counts.blocked += 1;

      /**
       * What is actually owed, from the ladder, capped by the hold.
       *
       * **Not the whole deposit.** A renter two days late on a $25/day item owes two days, not the
       * $200 their owner happened to ask for — the deposit is security, not a penalty, and taking
       * all of it because the clock ran out would be a fine nobody specified.
       */
      const held = Math.max(0, Math.round(booking.depositHold?.amountCents ?? 0));
      if (!booking.depositHold || booking.depositHold.status !== "authorized" || held <= 0) {
        counts.noDeposit += 1;
        continue;
      }

      const dailyRateCents = Math.round(
        ((booking.pricing as { dailyRate?: number } | undefined)?.dailyRate ?? 0) * 100
      );
      const fee = lateFeeFor(
        booking as never,
        { dailyRateCents, depositHeldCents: held },
        (item?.location as never) ?? null,
        now
      );

      try {
        const settled = await depositService.settle(
          id,
          fee.payableCents,
          `Item not returned — ${fee.daysCharged} day(s) late at ${
            dailyRateCents / 100
          }/day`,
          { kind: "system" }
        );
        counts.settledCents += settled.capturedCents;
      } catch (err) {
        /**
         * The block stands even if the money does not. Those are separate consequences and the
         * renter still has somebody's item — rolling back the block because a card failed would be
         * the wrong one to give up.
         */
        counts.settlementFailed += 1;
        logger.error(
          `[escalate-not-returned] blocked the renter but could not settle the deposit on ${id}: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      }

      counts.escalated += 1;
    } catch (err) {
      logger.error(
        `[escalate-not-returned] could not escalate booking ${id}: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  return counts;
};

export const escalateNotReturnedJob: ScheduledJob = {
  name: "escalate-not-returned",
  /**
   * Every 30 minutes. The deadline is 24 hours, so the renter gets 24h00 to 24h30 — erring in their
   * favour, which is the right direction for a job that blocks accounts and takes money.
   */
  everyMs: 30 * 60 * 1000,
  leaseMs: 10 * 60 * 1000,
  run: escalateNotReturned,
};
