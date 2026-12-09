import { CANCELLATION_POLICY, EndableBooking, rentalEndsAt } from "./cancellation.helper";
import { TimeZoneLocation } from "./timezone.helper";

/**
 * The security deposit — section 2 of the client's November brief.
 *
 * It had been **removed** from this product: `CLAUDE.md` recorded "Security deposit: none. Nothing
 * in this codebase ever refunded one", and `pricing.securityDeposit` is hard-coded to `0`. Section 2
 * brings it back as a **per-listing, owner-chosen amount, held as a card pre-authorization and never
 * charged upfront** — which is a different thing from the $100 that pre-2026-09 bookings folded into
 * their total, and the difference matters more than it looks. See `holdCents` below.
 *
 * This file decides three things and touches nothing: how much, until when, and whether a hold can
 * cover it at all. Same shape as `charge-window.helper.ts`, and for the same reason — the booking
 * path, the owner's warning and the release job all have to agree, and a rule written in three
 * places eventually disagrees with itself.
 */

/**
 * How long after the rental ends the hold has to survive.
 *
 * Three days, from their own arithmetic: **24 hours for the owner to claim, 48 for the renter to
 * respond**, and then Atussa decides. A hold that lapses before that window closes leaves a claim
 * with nothing behind it.
 */
export const HOLD_DAYS_AFTER_END = 3;

/**
 * The longest a single card authorization can be relied on.
 *
 * Seven days is the widely documented default, and extended authorizations are generally restricted
 * to merchant categories like lodging and car rental. Their §11 asks us to confirm this and their
 * own legal text already hedges it — *"Atussa does not represent that funds are guaranteed"*.
 *
 * **Automatic renewal is deliberately not built.** It would make a 20-day rental possible, and it is
 * also the part that can leave a rental unsecured: a renewal takes a new hold before releasing the
 * old, and getting that order wrong — or having the renewal declined — is worse than never promising
 * it. Of 25 real bookings, 20 are five days or shorter, so one hold covers the overwhelming majority
 * and the rest get the warning their §2.3 asks for.
 */
export const MAX_HOLD_DAYS = 7;

export interface DepositDecision {
  /**
   * What to hold, in **cents**. Zero means no deposit on this listing, which is not an error.
   *
   * **It is never added to `totalAmount`.** A hold reserves credit and moves no money, so folding it
   * into the renter's total would charge them for it — which is exactly what pre-2026-09 bookings
   * did with their $100, and why a 50% cancellation of one of those breakdowns is refused as
   * unapportionable to this day. The deposit is a sibling of the price, not part of it.
   */
  holdCents: number;
  /** True when the owner set an amount. Distinguishes "no deposit" from "never asked". */
  ownerSetAmount: boolean;
  /** When the hold must remain valid until: the rental's end plus the claim window. */
  holdUntil: Date;
  /** How many days the hold would have to survive from now. */
  holdDaysNeeded: number;
  /**
   * True when a single authorization cannot cover the rental, so §2.3's warning applies: the owner
   * is told before accepting and may refuse.
   */
  exceedsHoldWindow: boolean;
  /** The reconstructed end instant the window is measured from, and how much of it was inferred. */
  endsAt: Date;
  timeZone: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * What to hold on a booking, until when, and whether one authorization can do it.
 *
 * @param depositAmount the listing's own `depositAmount`, in **dollars**, as the owner set it.
 *   `undefined`, `null` and `0` all mean no deposit — and they mean it for different reasons. The
 *   field carries a schema `default: 0`, so of 28 live listings 12 hold nothing and 13 hold a zero
 *   nobody typed; neither is an owner saying "no deposit". `ownerSetAmount` keeps the distinction so
 *   a prompt can ask, which is the same trap the delivery fee had (DO-NOT #13).
 * @param now injectable so a suite can place a booking anywhere in the window.
 */
export const depositFor = (
  booking: EndableBooking,
  depositAmount: number | null | undefined,
  location?: TimeZoneLocation | null,
  now: Date = new Date()
): DepositDecision => {
  const end = rentalEndsAt(booking, location);

  /**
   * Measured from the **reconstructed** end, never from `endDate` as stored. The default return
   * hour is 23:59 rather than a plausible-looking 18:00, so a hold is asked to cover a few hours
   * more than it strictly must rather than expiring while the renter still has the item
   * (DO-NOT #16, and `CANCELLATION_POLICY.DEFAULT_RETURN_HOUR`).
   */
  const holdUntil = new Date(end.at.getTime() + HOLD_DAYS_AFTER_END * DAY_MS);
  const holdDaysNeeded = (holdUntil.getTime() - now.getTime()) / DAY_MS;

  const dollars = typeof depositAmount === "number" && Number.isFinite(depositAmount)
    ? depositAmount
    : 0;
  const ownerSetAmount = dollars > 0;

  return {
    holdCents: ownerSetAmount ? Math.round(dollars * 100) : 0,
    ownerSetAmount,
    holdUntil,
    holdDaysNeeded: Math.round(holdDaysNeeded * 100) / 100,
    /**
     * Only a listing that actually has a deposit can exceed the window. A rental with no deposit
     * needs no hold, so warning its owner about hold length would be a warning about nothing —
     * and §2.3's warning exists so the owner can *refuse the booking*, which would be an absurd
     * thing to offer over a deposit of zero.
     */
    exceedsHoldWindow: ownerSetAmount && holdDaysNeeded > MAX_HOLD_DAYS,
    endsAt: end.at,
    timeZone: end.timeZone,
  };
};

/**
 * The sentence the owner is shown before accepting a rental too long for one hold (§2.3).
 *
 * Says what cannot be guaranteed and what their choice is, because "this rental is too long" tells
 * an owner nothing they can act on. It does **not** promise a renewal — that is the part not built,
 * and promising it here is how a product comes to claim something the code does not do.
 */
export const holdWindowWarning = (d: DepositDecision): string =>
  `This rental needs the deposit held for about ${Math.ceil(d.holdDaysNeeded)} days, and a card ` +
  `authorization can only be relied on for about ${MAX_HOLD_DAYS}. If you accept, the deposit may ` +
  `expire before the rental ends and Atussa cannot guarantee it will be available for a claim. ` +
  `You may decline this booking instead.`;

/** The default return hour this file depends on, re-exported so a reader can find it. */
export const DEFAULT_RETURN_HOUR = CANCELLATION_POLICY.DEFAULT_RETURN_HOUR;
