import { RentalStart, StartableBooking, rentalStartsAt } from "./cancellation.helper";
import { TimeZoneLocation } from "./timezone.helper";

/**
 * **When the renter is actually charged** — section 0 of the client's November brief, which replaces
 * "charge at booking" with three windows.
 *
 * | Booking made | What happens |
 * |---|---|
 * | under 48h before the start | charge immediately |
 * | 48h to 7 days | authorize now, capture 48h before the start |
 * | more than 7 days | save the card, charge 48h before the start |
 *
 * The reason for three windows rather than one is the **life of a card authorization**. A hold is
 * good for about 7 days, so it can cover a booking made a few days out and nothing longer — "a hold
 * taken a month ahead is dead long before the rental". Charging at booking instead, which is what
 * happens today, takes the renter's money weeks before they get the item.
 *
 * This file only **decides**. It reads nothing, writes nothing and calls nothing external, so the
 * same function can answer a quote, drive the charge at booking time and tell the capture job what
 * is due — the way `quoteCancellation` is shared between a quote and the cancellation itself. A
 * decision made in two places is a decision that will eventually disagree with itself.
 */

/** Hours before the rental starts that a held or saved card is charged. Their §0 figure. */
export const CAPTURE_LEAD_HOURS = 48;

/**
 * The longest a booking can be from its start and still be covered by an authorization.
 *
 * 7 days, which is the documented life of a card hold. A booking further out than this cannot be
 * authorized at all — the hold would expire before the capture job reached it — which is why the
 * third window exists and why it needs a saved card rather than a hold.
 */
export const AUTHORIZE_MAX_DAYS = 7;

export type ChargeWindow =
  /** Charge the full amount now. The rental is close enough that there is nothing to wait for. */
  | "immediate"
  /** Authorize now, capture at −48h. The hold outlives the wait. */
  | "authorize_then_capture"
  /** Too far out for a hold: save the card now and charge it at −48h. */
  | "save_card";

export interface ChargeDecision {
  window: ChargeWindow;
  /**
   * When the capture job should take the money. `null` for `immediate`, where there is nothing to
   * come back for.
   *
   * Computed from the **reconstructed** start instant, never from `startDate` as stored: 18 of 22
   * bookings hold `startDate` at 00:00 UTC, which in Montreal is 19:00 the previous evening, so a
   * raw read puts the capture five hours out and, across midnight, a day out (DO-NOT #16).
   */
  captureAt: Date | null;
  /** Negative once the rental has started. Rounded to two decimals; the decision uses the exact value. */
  hoursUntilStart: number;
  startsAt: Date;
  timeZone: string;
  timeZoneSource: RentalStart["timeZoneSource"];
  clockSource: RentalStart["clockSource"];
  /**
   * True when `save_card` is the right answer but the booking is charged immediately anyway,
   * because saving a card is not built yet. See `SAVE_CARD_FALLBACK_REASON`.
   */
  fellBackToImmediate: boolean;
}

/**
 * Why a `save_card` booking is still charged at booking time today.
 *
 * Saving a card is a `SetupIntent`, which is a different Stripe object with its own confirmation
 * flow, its own stored-method plumbing and its own screen in the app. Until that exists, the only
 * two honest options for a booking more than 7 days out are to charge now — what has always
 * happened — or to authorize a hold that is guaranteed to be dead before the capture job runs.
 * Charging now is the one that does not silently lose the money, so the decision is **recorded**
 * rather than quietly made: `window` still says `save_card`, and `fellBackToImmediate` says what
 * actually happened.
 */
export const SAVE_CARD_FALLBACK_REASON =
  "A booking more than 7 days out needs a saved card, which is not built yet, so it is charged at " +
  "booking time as before.";

/**
 * Which window a booking falls in, and when its money should be taken.
 *
 * @param now injectable so a suite can place a booking in any window without waiting for a clock.
 */
export const chargeWindowFor = (
  booking: StartableBooking,
  location?: TimeZoneLocation | null,
  now: Date = new Date()
): ChargeDecision => {
  const start = rentalStartsAt(booking, location);
  const exactHours = (start.at.getTime() - now.getTime()) / 3_600_000;

  const base = {
    hoursUntilStart: Math.round(exactHours * 100) / 100,
    startsAt: start.at,
    timeZone: start.timeZone,
    timeZoneSource: start.timeZoneSource,
    clockSource: start.clockSource,
  };

  /**
   * The capture instant, which is the same for both deferred windows: 48 hours before the start.
   *
   * **It is never in the past, and that is arithmetic rather than a guard.** A deferred window
   * requires `exactHours > CAPTURE_LEAD_HOURS`, so `start − 48h` is always later than `now`. The
   * first version of this clamped it forward "in case the job was down", which looked prudent and
   * was dead code — there is no input that reaches it.
   *
   * The real consequence is for the **capture job**, and it is the opposite of a clamp: by the time
   * a capture is due, the booking is inside 48 hours and `chargeWindowFor` would now call it
   * `immediate`. So the job must read the `captureDueAt` **stored** when the booking was made and
   * must never re-derive the window to decide whether something is due.
   */
  const captureAt = new Date(start.at.getTime() - CAPTURE_LEAD_HOURS * 3_600_000);

  // At or inside the lead time there is nothing to defer — including a rental already under way,
  // which is what a negative `exactHours` means. Charge it.
  if (exactHours <= CAPTURE_LEAD_HOURS) {
    return { ...base, window: "immediate", captureAt: null, fellBackToImmediate: false };
  }

  if (exactHours <= AUTHORIZE_MAX_DAYS * 24) {
    return {
      ...base,
      window: "authorize_then_capture",
      captureAt,
      fellBackToImmediate: false,
    };
  }

  // More than 7 days out: the right answer is a saved card, and the honest answer today is to
  // charge now and say so.
  return { ...base, window: "save_card", captureAt, fellBackToImmediate: true };
};

/**
 * Whether this decision means the charge is deferred rather than taken now.
 *
 * Reads `fellBackToImmediate` as well as the window, so a `save_card` booking that is in fact being
 * charged today is correctly reported as not deferred. A caller checking only
 * `window !== "immediate"` would wait for a capture that is never coming.
 */
export const isDeferredCharge = (d: ChargeDecision): boolean =>
  d.window !== "immediate" && !d.fellBackToImmediate;
