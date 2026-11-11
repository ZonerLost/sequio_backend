import { BookingModel } from "../../models/booking.model";
import { ItemModel } from "../../models/item.model";
import { rentalEndsAt } from "../../helpers/cancellation.helper";
import { TimeZoneLocation } from "../../helpers/timezone.helper";
import { notifyReturnPhotoReminder } from "../../helpers/notification.triggers";
import { getId } from "../../helpers/id.helper";
import { ScheduledJob, JobResult } from "../scheduler";

/**
 * Reminds the renter to photograph the item shortly before the rental is due back.
 *
 * Section 9, verbatim: *"Renter - just before return: send a push reminder about 30 minutes before
 * scheduled return with direct camera/booking access."*
 *
 * This is the one reminder in sections 9 and 10 that stands on its own. The 12-hour, 22-hour and
 * 24-hour reminders all count against the **claim window**, which needs the deposit and claims
 * modules, and those wait on the client's authorization-timing decision. This one needs only a
 * return time and a renter, both of which exist today — and the photos it asks for already upload,
 * through `POST /bookings/:id/post-photos`.
 *
 * ## The window, and why it is a window rather than an instant
 *
 * The job ticks every five minutes, so "30 minutes before" is really "somewhere in the 25–35 minute
 * band". A booking whose reminder is missed entirely — the process was down, the lease was held —
 * must still be reminded, so the window has a floor rather than a lower edge: anything inside
 * `REMIND_BEFORE_MS` of the end that has not been reminded yet gets one, including a rental already
 * slightly overdue. A late reminder is useful; a silent one is not. It stops at the end of the
 * grace period, because a reminder two days after the return was due is noise.
 *
 * ## Sent once, and the reason it needs a field
 *
 * Every other job here is idempotent by filtering on the state it is about to change — a boost that
 * is off is not turned off again. A reminder changes no state, so there is nothing to filter on and
 * it would fire every tick for an hour. `reminders.returnPhotoSentAt` is that filter. It is checked
 * in the query *and* claimed atomically before the notification is sent, so two instances racing on
 * a tick cannot both message the same renter.
 *
 * The notification is **awaited here, unlike everywhere else in this codebase**. The usual rule is
 * `.catch(() => {})` and never await (DO-NOT #8), because a notification must not fail a user's
 * request — but here the notification *is* the work, and the whole run is already wrapped by the
 * scheduler. Swallowing the failure would mark the reminder sent when it was not.
 */

/** How far before the scheduled return the prompt is useful. Section 9 says "about 30 minutes". */
const REMIND_BEFORE_MS = 30 * 60 * 1000;

/**
 * How long after the scheduled return a reminder is still worth sending. Six hours: late enough to
 * cover a process that was down over an evening, short enough that nobody is reminded to photograph
 * an item they returned yesterday.
 */
const GRACE_MS = 6 * 60 * 60 * 1000;

/** Statuses in which the item is still out and a return is still ahead. */
const REMINDABLE = ["active", "awaiting_return", "ready_for_handover"];

type Candidate = {
  _id: unknown;
  endDate?: Date | null;
  pickupTimeTo?: string | null;
  item?: unknown;
  renter?: unknown;
};

const run = async (): Promise<JobResult> => {
  const now = new Date();

  const candidates = (await BookingModel.find({
    status: { $in: REMINDABLE },
    "returned.at": null,
    "reminders.returnPhotoSentAt": null,
    // Generous UTC pre-filter; the zone-aware helper below decides. `endDate` is a calendar date on
    // 18 of 23 bookings, so a day either side is the honest width.
    endDate: {
      $ne: null,
      $gte: new Date(now.getTime() - 48 * 60 * 60 * 1000),
      $lte: new Date(now.getTime() + 48 * 60 * 60 * 1000),
    },
  })
    .select("endDate pickupTimeTo item renter")
    .limit(500)
    .lean()) as unknown as Candidate[];

  if (candidates.length === 0) return { reminded: 0, due: 0 };

  const itemIds = [...new Set(candidates.map((b) => String(b.item)).filter(Boolean))];
  const items = await ItemModel.find({ _id: { $in: itemIds } })
    .select("location title")
    .lean();
  const itemsById = new Map(items.map((i) => [String(i._id), i]));

  let reminded = 0;
  let due = 0;
  let failed = 0;

  for (const b of candidates) {
    if (!b.endDate) continue;
    const item = itemsById.get(String(b.item)) as
      | { location?: TimeZoneLocation; title?: string }
      | undefined;

    const endsAt = rentalEndsAt(
      { endDate: b.endDate, pickupTimeTo: b.pickupTimeTo },
      item?.location
    ).at;
    const msUntilEnd = endsAt.getTime() - now.getTime();
    if (msUntilEnd > REMIND_BEFORE_MS) continue; // still too early to be useful
    if (msUntilEnd < -GRACE_MS) continue; // too late to be anything but noise
    due += 1;

    /**
     * Claim it before sending. `findOneAndUpdate` with the null check in the filter is what makes
     * two instances on the same tick send one message rather than two — the second finds nothing.
     */
    const claimed = await BookingModel.findOneAndUpdate(
      { _id: b._id as string, "reminders.returnPhotoSentAt": null },
      { $set: { "reminders.returnPhotoSentAt": now } },
      { returnDocument: "after" }
    );
    if (!claimed) continue;

    try {
      await notifyReturnPhotoReminder(
        getId(b.renter),
        item?.title ?? "your rental",
        String(b._id)
      );
      reminded += 1;
    } catch {
      /**
       * Hand the booking back rather than recording a reminder nobody received. The next tick
       * retries it, and the grace window is what bounds how long that can go on.
       */
      await BookingModel.updateOne(
        { _id: b._id as string },
        { $unset: { "reminders.returnPhotoSentAt": "" } }
      );
      failed += 1;
    }
  }

  return failed > 0 ? { reminded, due, failed } : { reminded, due };
};

export const returnPhotoReminderJob: ScheduledJob = {
  name: "return-photo-reminder",
  /**
   * Five minutes, which sets how precise "about 30 minutes before" actually is. Section 9 says
   * "about", and a prompt that lands 27 or 33 minutes ahead serves the same purpose; a tick short
   * enough to hit 30 exactly would quadruple the queries for nothing.
   */
  everyMs: 5 * 60 * 1000,
  run,
};
