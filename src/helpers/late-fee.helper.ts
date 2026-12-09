import { EndableBooking, rentalEndsAt } from "./cancellation.helper";
import { TimeZoneLocation } from "./timezone.helper";

/**
 * Late returns — section 3 of the client's November brief.
 *
 * Their ladder, verbatim: *"nothing under an hour, half a day to five hours, one day at five hours,
 * then a day per 24 hours."*
 *
 * | How late | Charged |
 * |---|---|
 * | under 1 hour | nothing |
 * | 1 to 5 hours | **half** a day |
 * | 5 hours onward | **one** day, and another for every further 24 hours |
 *
 * Decides and touches nothing, like `charge-window.helper.ts` and `deposit.helper.ts`. The renter's
 * screen, the owner's screen, the admin's screen and whatever eventually captures the deposit all
 * have to agree on one number, and a figure computed in four places is a figure that will differ.
 */

/** Below this, a late return costs nothing. Their grace. */
export const FREE_GRACE_HOURS = 1;
/** From the grace to here, half a day. At it and beyond, whole days. */
export const HALF_DAY_UNTIL_HOURS = 5;

export interface LateFeeDecision {
  /** Negative when the item is back early or on time. Rounded to two decimals. */
  hoursLate: number;
  /** 0, 0.5, or a whole number of days. The ladder's output before any cap. */
  daysCharged: number;
  /** What the ladder comes to, in cents, before the deposit cap. */
  feeCents: number;
  /** What can actually be taken: the fee, capped by the deposit held. */
  payableCents: number;
  /** True when the ladder wanted more than the deposit could cover. */
  cappedByDeposit: boolean;
  /** The daily rate the fee was computed from, in cents. */
  dailyRateCents: number;
  /** The planned end the lateness is measured from, and the zone it was read in. */
  endsAt: Date;
  timeZone: string;
  /** Set when an administrator has judged the delay the owner's fault. */
  waived: boolean;
  waivedReason: string | null;
}

const HOUR_MS = 3_600_000;

/**
 * The ladder, as days.
 *
 * Expressed as a function of hours rather than a table so the "and another for every further 24
 * hours" part is one line instead of an open-ended list. At exactly five hours it is **one** day,
 * not half plus something — their wording puts the step there, and a renter five hours late is in
 * the same band as one nineteen hours late.
 */
export const lateDaysFor = (hoursLate: number): number => {
  if (hoursLate < FREE_GRACE_HOURS) return 0;
  if (hoursLate < HALF_DAY_UNTIL_HOURS) return 0.5;
  return 1 + Math.floor((hoursLate - HALF_DAY_UNTIL_HOURS) / 24);
};

/**
 * What a late return costs, and what of it can actually be taken.
 *
 * @param dailyRateCents the rate **stored on the booking**, not the listing's current price. A
 *   rental agreed at $25/day stays a $25/day rental if the owner raises their price afterwards —
 *   the same rule that makes a refund read the stored breakdown rather than the live model.
 * @param depositHeldCents what is actually held. Section 3's fees are taken from the deposit and
 *   capped by it, so a ladder that comes to more than the hold is reported with `cappedByDeposit`
 *   rather than quietly reduced: the owner is owed the difference even if Atussa cannot take it.
 * @param ownerAtFault an administrator's judgement that the delay was the owner's doing. **Not a
 *   rule** — their brief is explicit that this is a human decision, so there is no condition here
 *   that tries to infer it.
 * @param now injectable, so a suite can sit anywhere on the ladder.
 */
export const lateFeeFor = (
  booking: EndableBooking,
  opts: {
    dailyRateCents: number;
    depositHeldCents?: number;
    ownerAtFault?: boolean;
    ownerAtFaultReason?: string | null;
    returnedAt?: Date | null;
  },
  location?: TimeZoneLocation | null,
  now: Date = new Date()
): LateFeeDecision => {
  const end = rentalEndsAt(booking, location);

  /**
   * Measured to the **recorded return** when there is one, and to now while the item is still out.
   *
   * `returned.at` is what every other deadline in this codebase hangs off, and it is the honest
   * reading: a renter who brought the item back three hours late owes three hours of lateness
   * however long it then took anybody to look at the booking. Falling back to `now` is what makes
   * the figure live for an item that has not come back at all.
   */
  const reference = opts.returnedAt ?? now;
  const exactHours = (reference.getTime() - end.at.getTime()) / HOUR_MS;

  const dailyRateCents = Math.max(0, Math.round(opts.dailyRateCents || 0));
  const waived = Boolean(opts.ownerAtFault);
  const days = waived ? 0 : lateDaysFor(exactHours);
  const feeCents = Math.round(days * dailyRateCents);

  const held = Math.max(0, Math.round(opts.depositHeldCents ?? 0));
  const payableCents = Math.min(feeCents, held);

  return {
    hoursLate: Math.round(exactHours * 100) / 100,
    daysCharged: days,
    feeCents,
    payableCents,
    /**
     * Only a cap when something was actually lost to it. A fee of zero against a deposit of zero is
     * not "capped" — reporting it as such would have every on-time return claim it was limited by a
     * deposit it never needed.
     */
    cappedByDeposit: feeCents > payableCents,
    dailyRateCents,
    endsAt: end.at,
    timeZone: end.timeZone,
    waived,
    waivedReason: waived ? opts.ownerAtFaultReason ?? "The delay was the owner's responsibility." : null,
  };
};

/**
 * How long after the planned end an item may be reported as not returned.
 *
 * One hour, from their §3. It matches the ladder's grace on purpose: the moment a return stops being
 * free is the moment it becomes reportable, so an owner is never in the position of being charged
 * nothing while also being unable to say anything.
 */
export const NOT_RETURNED_REPORTABLE_AFTER_HOURS = 1;

/**
 * How long after that report the renter's account is blocked and the deposit captured.
 *
 * 24 hours, from their §3, and **reversible if the item turns up** — which is why nothing here
 * deletes anything. The block and the capture are consequences to be undone, not facts to be
 * recorded.
 */
export const NOT_RETURNED_ESCALATE_AFTER_HOURS = 24;

/** Whether an item may be reported as not returned yet. */
export const canReportNotReturned = (
  booking: EndableBooking,
  location?: TimeZoneLocation | null,
  now: Date = new Date()
): { allowed: boolean; hoursLate: number; reportableInHours: number } => {
  const end = rentalEndsAt(booking, location);
  const hoursLate = (now.getTime() - end.at.getTime()) / HOUR_MS;
  return {
    allowed: hoursLate >= NOT_RETURNED_REPORTABLE_AFTER_HOURS,
    hoursLate: Math.round(hoursLate * 100) / 100,
    reportableInHours:
      Math.round(Math.max(0, NOT_RETURNED_REPORTABLE_AFTER_HOURS - hoursLate) * 100) / 100,
  };
};
