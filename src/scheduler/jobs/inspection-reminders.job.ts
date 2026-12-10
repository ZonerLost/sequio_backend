import { BookingModel } from "../../models/booking.model";
import { ItemModel } from "../../models/item.model";
import { DisputeModel } from "../../models/dispute.model";
import { notifyInspectionStage } from "../../helpers/notification.triggers";
import { getId } from "../../helpers/id.helper";
import { ScheduledJob, JobResult } from "../scheduler";
import { logger } from "../../config/logger";

/**
 * Section 9's inspection reminder schedule: **12 hours, 22 hours and 24 hours** into the owner's
 * 24-hour window to inspect a returned item and report a problem.
 *
 * These are the three reminders that `return-photo-reminder` was written alongside and could not
 * include, because they count against the **claim window** and that needed the deposit and the
 * claims interlock. Both exist now, so they can finally be built.
 *
 * ## The clock here is an instant, which makes this the easy one
 *
 * Every other deadline in this codebase has to go through `rentalStartsAt` / `rentalEndsAt`, because
 * `startDate` and `endDate` are calendar dates stored at 00:00 UTC and reading them as instants is
 * five hours out in Montreal and a day out across midnight (DO-NOT #16). **`returned.at` is not one
 * of those.** It is stamped when somebody confirmed the return, so it is a real moment and the
 * arithmetic is plain subtraction. No listing load, no zone, no clock source.
 *
 * That is also why the window hangs off `returned.at` rather than `endDate`: an item returned two
 * days early gives the owner 24 hours from when they actually got it back, not from a date in the
 * booking nobody met.
 *
 * ## A live claim stops the reminders entirely
 *
 * The whole purpose of these messages is "report a problem if there is one". An owner who has
 * already opened a dispute **has** reported one, and reminding them to do it again is the platform
 * failing to notice what it was told. Checked per booking and freshly, like the deposit release
 * does, so a dispute opened in the minutes since the query is seen.
 *
 * ## Each stage is handled once, and a missed stage lapses rather than firing late
 *
 * A reminder changes no state, so there is nothing to filter on and it would fire every tick for
 * hours — the same reason `reminders.returnPhotoSentAt` exists. Three markers here, one per stage,
 * each claimed atomically before its notification is sent.
 *
 * **A stage whose moment has passed is stamped without being sent.** A process down overnight must
 * not wake up and deliver "you have 12 hours left" to somebody whose window shut eight hours ago —
 * three notifications at once, two of them false. Past its grace, the stage is marked handled and
 * counted as `lapsed`, and the stored notification row is what proves whether anything was sent.
 *
 * **The grace is per stage, because the three sentences do not age alike.** A countdown goes false;
 * "the 24 hours have passed" cannot. So the nudges lapse after 90 minutes and the close survives a
 * day, which means a night of downtime still tells the renter nothing was reported — the one
 * message here they are waiting on — while never claiming time that is gone.
 */

const HOUR_MS = 60 * 60 * 1000;

/**
 * The window itself. 24 hours is the client's; the two nudges are at 12 and 22 hours as section 9
 * specifies — half way, and then close enough to the end that there is still time to act on it.
 */
const WINDOW_HOURS = 24;

/**
 * How late a **nudge** may still be sent. Ninety minutes, deliberately much tighter than the six
 * hours `return-photo-reminder` allows, and for the opposite reason: that one says "photograph the
 * item soon", which stays true for hours, while these say "you have about 12 hours left" — a
 * sentence that as it ages does not go stale, it goes **false**. A nudge three hours late tells
 * somebody they have time that is gone.
 */
const NUDGE_GRACE_MS = 90 * 60 * 1000;

/**
 * How late the **close** may still be sent, and why it is sixteen times the nudges'.
 *
 * "The 24 hours have passed" is as true at 2am as it was at midnight — it is a statement of fact,
 * not a countdown, so age cannot make it wrong. Giving it the nudges' grace would mean a process
 * down overnight never tells the renter that nothing was reported, which is the one message in this
 * whole schedule they are actually waiting on, and the reason they would otherwise contact support.
 *
 * So a night of downtime delivers the close late and drops the two nudges entirely. That is the
 * right trade in both directions, and it is the asymmetry a single grace constant hid.
 */
const CLOSE_GRACE_MS = 24 * 60 * 60 * 1000;

/** The pre-filter has to be wide enough for the most forgiving stage. */
const MAX_GRACE_MS = Math.max(NUDGE_GRACE_MS, CLOSE_GRACE_MS);

/** Dispute states that mean the owner has already reported something. */
const LIVE_DISPUTE_STATUSES = ["open", "under_review"];

type Stage = {
  /** Hours into the window. */
  at: number;
  /** The marker field that makes it fire once. */
  field: "inspection12hAt" | "inspection22hAt" | "inspection24hAt";
  key: string;
  /** How late this particular stage may still be sent — see the two constants above. */
  graceMs: number;
};

const STAGES: Stage[] = [
  { at: 12, field: "inspection12hAt", key: "12h", graceMs: NUDGE_GRACE_MS },
  { at: 22, field: "inspection22hAt", key: "22h", graceMs: NUDGE_GRACE_MS },
  { at: WINDOW_HOURS, field: "inspection24hAt", key: "24h", graceMs: CLOSE_GRACE_MS },
];

type Candidate = {
  _id: unknown;
  item?: unknown;
  owner?: unknown;
  renter?: unknown;
  returned?: { at?: Date | null } | null;
  reminders?: Record<string, Date | null | undefined> | null;
};

const run = async (): Promise<JobResult> => {
  const now = new Date();
  const counts = {
    due: 0,
    sent: 0,
    lapsed: 0,
    heldByDispute: 0,
    failed: 0,
  };

  /**
   * Only `returned_awaiting_inspection`. That is the status the window runs in — a booking an
   * administrator has since completed, or one that went to a dispute, is no longer waiting on an
   * inspection and nobody should be nudged about it.
   *
   * The UTC pre-filter is exact rather than generous, because `returned.at` is a real instant: a
   * window that opened more than 24 hours plus the grace ago has nothing left to do.
   */
  const candidates = (await BookingModel.find({
    status: "returned_awaiting_inspection",
    "returned.at": {
      $ne: null,
      $gte: new Date(now.getTime() - (WINDOW_HOURS * HOUR_MS + MAX_GRACE_MS)),
      $lte: now,
    },
  })
    .select("item owner renter returned reminders")
    .limit(500)
    .lean()) as unknown as Candidate[];

  if (candidates.length === 0) return { sent: 0, due: 0 };

  const itemIds = [...new Set(candidates.map((b) => String(b.item)).filter(Boolean))];
  const items = await ItemModel.find({ _id: { $in: itemIds } })
    .select("title")
    .lean();
  const titleById = new Map(items.map((i) => [String(i._id), (i as { title?: string }).title]));

  for (const b of candidates) {
    const returnedAt = b.returned?.at;
    if (!returnedAt) continue;

    const pending = STAGES.filter((st) => !b.reminders?.[st.field]);
    if (pending.length === 0) continue;

    /**
     * A live claim stops every remaining stage. Checked once per booking rather than per stage, and
     * **after** establishing there is something to send, so the ordinary case costs no query.
     */
    const claimed = await DisputeModel.countDocuments({
      booking: b._id as string,
      status: { $in: LIVE_DISPUTE_STATUSES },
    });
    if (claimed > 0) {
      counts.heldByDispute += 1;
      continue;
    }

    const title = titleById.get(String(b.item)) ?? "your item";
    const elapsedMs = now.getTime() - new Date(returnedAt).getTime();

    for (const stage of pending) {
      const stageAtMs = stage.at * HOUR_MS;
      if (elapsedMs < stageAtMs) continue; // not yet
      counts.due += 1;

      /**
       * Claim the stage before sending, so two instances on one tick send one message. The marker
       * is set whether or not a notification follows, because its job is "this stage will not fire
       * again" — the notification row is the record of what was received.
       */
      const won = await BookingModel.findOneAndUpdate(
        { _id: b._id as string, [`reminders.${stage.field}`]: null },
        { $set: { [`reminders.${stage.field}`]: now } },
        { returnDocument: "after" }
      );
      if (!won) continue;

      /** Too late to be true rather than merely late. Stamped above, so it never fires again. */
      if (elapsedMs > stageAtMs + stage.graceMs) {
        counts.lapsed += 1;
        logger.info(
          `[inspection-reminders] ${stage.key} lapsed for booking ${String(b._id)} — ` +
            `${Math.round(elapsedMs / HOUR_MS)}h elapsed, not sent`
        );
        continue;
      }

      /**
       * Awaited, like `return-photo-reminder` and against DO-NOT #8, because here the notification
       * **is** the work and the run is already wrapped by the scheduler.
       */
      try {
        if (stage.field === "inspection24hAt") {
          /**
           * The close goes to **both** parties, and they are told different things. The owner can
           * no longer report; the renter learns nothing was reported, which is the one thing they
           * have been waiting on and the reason they would otherwise contact support.
           */
          await notifyInspectionStage(
            getId(b.owner),
            title,
            "inspection_window_closed_owner",
            String(b._id)
          );
          await notifyInspectionStage(
            getId(b.renter),
            title,
            "inspection_window_closed_renter",
            String(b._id)
          );
        } else {
          /** The nudges go to the owner alone — they are the only one who can inspect. */
          await notifyInspectionStage(
            getId(b.owner),
            title,
            stage.field === "inspection12hAt"
              ? "inspection_reminder_12h"
              : "inspection_reminder_22h",
            String(b._id)
          );
        }
        counts.sent += 1;
      } catch (err) {
        /**
         * Hand the stage back rather than recording one that nobody received. The next tick retries
         * it, and the grace window bounds how long that can go on — past it the stage lapses, which
         * is the right end state for a sentence that is no longer true.
         */
        await BookingModel.updateOne(
          { _id: b._id as string },
          { $unset: { [`reminders.${stage.field}`]: "" } }
        );
        counts.failed += 1;
        logger.error(
          `[inspection-reminders] ${stage.key} failed for booking ${String(b._id)}: ${String(err)}`
        );
      }
    }
  }

  return counts.failed > 0 || counts.lapsed > 0 || counts.heldByDispute > 0
    ? counts
    : { sent: counts.sent, due: counts.due };
};

export const inspectionRemindersJob: ScheduledJob = {
  name: "inspection-reminders",
  /**
   * Fifteen minutes. The stages are hours apart and the copy says "about 12 hours" and "about 2
   * hours", so a tick finer than this buys precision nobody can read — while the 90-minute grace is
   * what actually decides whether a stage is still honest.
   */
  everyMs: 15 * 60 * 1000,
  run,
};
