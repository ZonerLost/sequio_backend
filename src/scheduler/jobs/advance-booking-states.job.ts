import { BookingModel } from "../../models/booking.model";
import { ItemModel } from "../../models/item.model";
import {
  isPaidStatus,
  rentalEndsAt,
  rentalStartsAt,
} from "../../helpers/cancellation.helper";
import { TimeZoneLocation } from "../../helpers/timezone.helper";
import { ScheduledJob, JobResult } from "../scheduler";

/**
 * Writes the two booking states the client's specification lists and nothing produced.
 *
 * Section 10 names eight booking states. Six of them are written somewhere: an owner accepts or
 * declines, `confirmHandover` writes `active`, `confirmReturn` writes
 * `returned_awaiting_inspection`, and either party can cancel. **`ready_for_handover` and
 * `awaiting_return` were written by nothing at all** — declared in the enum, accepted by several
 * guards, documented in the lifecycle comment at the top of `booking.model.ts`, and unreachable.
 * A booking went straight from `accepted` to `active`, and an overdue rental looked identical to
 * one still comfortably running.
 *
 * Both transitions are time-based with no human to trigger them, which is why they needed a
 * scheduler and waited for one.
 *
 *   accepted  -> ready_for_handover   the rental period has arrived and it is paid for
 *   active    -> awaiting_return      the rental period has ended, item not back yet
 *
 * ## Three things not to change casually
 *
 * **The clock is the listing's, never the server's.** `startDate` and `endDate` are 00:00 UTC on 18
 * of 23 real bookings — calendar dates, not instants — so a naive comparison flips a Montreal
 * booking five hours early, and across midnight a whole day early. `rentalStartsAt` and
 * `rentalEndsAt` reconstruct the real instants from the listing's own zone (DO-NOT #16). That is
 * why this job loads each candidate's item: the zone comes from the listing's coordinates.
 *
 * **An unpaid booking does not become `ready_for_handover`.** The lifecycle says "and it is paid
 * for", and the state is a signal to both parties that the handover is on. Showing it for a booking
 * nobody has paid for tells an owner to go and meet someone who has not committed. It stays
 * `accepted`, which is exactly what it is.
 *
 * **Idempotent by filtering on the state it is about to leave**, like every job here. A re-run
 * finds nothing because the booking is no longer `accepted` or no longer `active`. Never filter on
 * time alone (see the scheduler contract).
 *
 * Deliberately silent: it sends no notifications. Section 10's photo prompts are a separate
 * requirement with their own timing, and a state change that quietly also messaged both parties
 * would be a second feature hiding inside this one.
 */

/** Pre-filter width. Mongo narrows generously by UTC date; the zone-aware helper then decides. */
const WINDOW_MS = 48 * 60 * 60 * 1000;

type Candidate = {
  _id: unknown;
  startDate?: Date | null;
  endDate?: Date | null;
  pickupTimeFrom?: string | null;
  pickupTimeTo?: string | null;
  paymentStatus?: string | null;
  item?: unknown;
};

/**
 * The listing's location for a batch of bookings, in one query.
 *
 * A populate per booking would be a query per booking; these run every few minutes and the
 * candidate set is small but not bounded, so the lookup is batched and the misses are simply
 * absent — `timeZoneFor(null)` already falls back to the default zone and says it did.
 */
const locationsFor = async (rows: Candidate[]): Promise<Map<string, TimeZoneLocation>> => {
  const ids = [...new Set(rows.map((r) => String(r.item)).filter((id) => id && id !== "undefined"))];
  if (ids.length === 0) return new Map();
  const items = await ItemModel.find({ _id: { $in: ids } })
    .select("location")
    .lean();
  return new Map(
    items.map((i) => [String(i._id), (i as { location?: TimeZoneLocation }).location ?? {}])
  );
};

const run = async (): Promise<JobResult> => {
  const now = new Date();
  const soon = new Date(now.getTime() + WINDOW_MS);

  // ── accepted -> ready_for_handover ────────────────────────────────────────────────────────────
  const startCandidates = (await BookingModel.find({
    status: "accepted",
    startDate: { $ne: null, $lte: soon },
  })
    .select("startDate pickupTimeFrom paymentStatus item")
    .limit(500)
    .lean()) as unknown as Candidate[];

  const startLocations = await locationsFor(startCandidates);
  let readyForHandover = 0;
  let unpaidAtStart = 0;

  for (const b of startCandidates) {
    if (!b.startDate) continue;
    if (!isPaidStatus(b.paymentStatus)) {
      // Counted rather than silently skipped: a pile of these is an unpaid-booking problem, and
      // "0 moved" would otherwise look the same as "nothing was due".
      const startsNow =
        rentalStartsAt(
          { startDate: b.startDate, pickupTimeFrom: b.pickupTimeFrom },
          startLocations.get(String(b.item))
        ).at <= now;
      if (startsNow) unpaidAtStart += 1;
      continue;
    }
    const startsAt = rentalStartsAt(
      { startDate: b.startDate, pickupTimeFrom: b.pickupTimeFrom },
      startLocations.get(String(b.item))
    ).at;
    if (startsAt > now) continue;

    const moved = await BookingModel.updateOne(
      { _id: b._id as string, status: "accepted" },
      { $set: { status: "ready_for_handover" } }
    );
    readyForHandover += moved.modifiedCount;
  }

  // ── active -> awaiting_return ─────────────────────────────────────────────────────────────────
  const endCandidates = (await BookingModel.find({
    status: "active",
    endDate: { $ne: null, $lte: soon },
    "returned.at": null,
  })
    .select("endDate pickupTimeTo item")
    .limit(500)
    .lean()) as unknown as Candidate[];

  const endLocations = await locationsFor(endCandidates);
  let awaitingReturn = 0;

  for (const b of endCandidates) {
    if (!b.endDate) continue;
    const endsAt = rentalEndsAt(
      { endDate: b.endDate, pickupTimeTo: b.pickupTimeTo },
      endLocations.get(String(b.item))
    ).at;
    if (endsAt > now) continue;

    /**
     * `returned.at` is re-checked in the filter, not just in the query above: the renter may have
     * confirmed the return in the seconds since, and moving a returned booking to
     * `awaiting_return` would walk the lifecycle backwards.
     */
    const moved = await BookingModel.updateOne(
      { _id: b._id as string, status: "active", "returned.at": null },
      { $set: { status: "awaiting_return" } }
    );
    awaitingReturn += moved.modifiedCount;
  }

  return { readyForHandover, awaitingReturn, unpaidAtStart };
};

export const advanceBookingStatesJob: ScheduledJob = {
  name: "advance-booking-states",
  /**
   * Ten minutes. These states are signals to a human — "go and meet them", "this is overdue" — and
   * nothing downstream measures money from them, so the resolution only has to be fine enough that
   * a person checking the app does not see a stale one. Money hangs off `handover.at`,
   * `returned.at` and `rentalEndsAt`, none of which this job writes.
   */
  everyMs: 10 * 60 * 1000,
  run,
};
