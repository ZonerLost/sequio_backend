/**
 * What a renter gets back when they cancel, and who keeps the rest.
 *
 * The client's policy, verbatim from their Q1 and reproduced in `IMPLEMENTATION_PLAN.md`:
 *
 * | Window | Renter gets | Notes |
 * |---|---|---|
 * | more than 48h before start | 100%, including the 15% and refundable taxes | release the deposit hold |
 * | 24–48h | 50% of base automatically; the owner may approve the other 50% | the 15% is non-refundable |
 * | under 24h | nothing | release the hold, allocate the retained price 85/15 |
 *
 * **Everything here is a pure function of the stored breakdown and two instants.** Nothing reads the
 * current pricing model, because a booking must be refunded under the rules it was priced by — a
 * booking agreed in September does not become a November booking because an environment variable
 * changed. That is the same reason `pricing` is stored on the booking and never recomputed.
 *
 * ## The one thing that makes both pricing models collapse into one calculation
 *
 * Under 2026-09 the renter pays rental + delivery + the Atussa Fee + tax on that fee. Under 2026-11
 * they pay rental + delivery + a 15% markup + tax on the lot. Different fields, different bases —
 * but in **both** models the renter's total is exactly:
 *
 *     rentalAmount + deliveryFee + renterFee.amount + renterFee.taxTotal
 *
 * so the refund arithmetic needs four numbers and no model branch. Note `renterFee.taxTotal`, not
 * `taxTotal`: under 2026-09 the latter also contains the tax on the owner's commission, which the
 * renter never paid and therefore cannot be refunded. Refunding `taxTotal` would hand the renter
 * $2.25 of someone else's tax on the client's own $100 example.
 *
 * ## Decisions taken here that the client has not confirmed
 *
 * Their specification is silent on three points and the money cannot be computed without answering
 * them. Each is isolated to one place so it is a one-line change when they answer — gaps 1 and 8 in
 * `CLIENT_DOCS_REVIEW.md`:
 *
 * 1. **Tax on a partial refund** follows what is refunded: the proportion of the taxable base that
 *    came back. Under `fees_only` the base is the non-refundable fee, so no tax returns; under
 *    `renter_total` the base includes the rental, so half a rental refund returns half that tax.
 *    Internally consistent and derivable from the stored breakdown rather than invented.
 * 2. **Delivery is refunded in full whenever any part of the rental is** — a delivery fee pays for a
 *    journey, and in the 24–48h window the journey has not been made. Retaining payment for a
 *    service nobody performed is the one outcome that is clearly wrong in both directions. In the
 *    under-24h window nothing is refunded, delivery included, because that is what the policy says.
 * 3. **"50% of base" is read as 50% of `rentalAmount`** — the discounted rental the renter actually
 *    paid — not of `basePrice`, which is pre-discount. Refunding half of a price nobody was charged
 *    would over-refund every discounted booking.
 */
import { PRICING } from "./pricing.helper";
import {
  TimeZoneLocation,
  TimeZoneSource,
  calendarDateOf,
  formatInZone,
  instantFromParts,
  parseClockTime,
  timeZoneFor,
} from "./timezone.helper";

export const CANCELLATION_POLICY = {
  /** Strictly more than this many hours before the start: everything comes back. */
  FULL_REFUND_HOURS: 48,
  /** At or after this many hours before the start, up to the boundary above: half the rental. */
  PARTIAL_REFUND_HOURS: 24,
  PARTIAL_REFUND_PERCENT: 50,
  /**
   * The local hour a rental is assumed to begin when the booking carries no pickup time.
   *
   * 09:00, because every one of the 12 bookings in this database that names a pickup time says
   * `"09:00 AM"`. It is an assumption either way, and this one is at least drawn from the data.
   *
   * It also errs in the renter's favour. A later assumed start pushes the 48- and 24-hour
   * boundaries later, so a renter cancelling near a boundary lands in the kinder tier. Where the
   * platform created the ambiguity — by storing a date with no time — the platform should not profit
   * from it.
   */
  DEFAULT_HANDOVER_HOUR: 9,
  /**
   * The hour a rental is assumed to end when the booking carries no `pickupTimeTo`.
   *
   * 23:59 rather than a plausible-looking 18:00, and the asymmetry with `DEFAULT_HANDOVER_HOUR` is
   * deliberate. Both defaults err the same way — **later** — but that means something different at
   * each end: a later assumed start pushes the cancellation boundaries later, and a later assumed
   * end cannot pay an owner for a rental that is still running. Guessing 18:00 on a booking whose
   * renter keeps the item until the evening pays the owner while the item is still out; guessing
   * the end of the day is at worst a few hours of patience. The 12 bookings that do carry
   * `pickupTimeTo` say 06:00 PM or 08:00 PM, so a stored value is used whenever there is one.
   */
  DEFAULT_RETURN_HOUR: 23,
  DEFAULT_RETURN_MINUTE: 59,
} as const;

/** `full` and `none` are self-explanatory; `partial` is the 24–48h band. */
export type CancellationTier = "full" | "partial" | "none";

export interface RentalStart {
  at: Date;
  timeZone: string;
  timeZoneSource: TimeZoneSource;
  /** Whether the time of day came from the booking or from `DEFAULT_HANDOVER_HOUR`. */
  clockSource: "pickup_time" | "default_hour";
}

export interface StartableBooking {
  startDate: Date | string;
  pickupTimeFrom?: string | null;
}

export interface RentalEnd {
  at: Date;
  timeZone: string;
  timeZoneSource: TimeZoneSource;
  /** Whether the time of day came from the booking or from `DEFAULT_RETURN_HOUR`. */
  clockSource: "pickup_time" | "default_hour";
}

export interface EndableBooking {
  endDate: Date | string;
  pickupTimeTo?: string | null;
}

/**
 * When the rental actually begins, as an instant.
 *
 * The calendar date comes from `startDate` read in UTC — that is how a date picker's choice was
 * recorded — and the time of day comes from `pickupTimeFrom` read in the **listing's** zone. Neither
 * half is usable alone: the stored `startDate` is 00:00 UTC on 18 of 22 bookings, which in Montreal
 * is 19:00 the evening before.
 */
export const rentalStartsAt = (
  booking: StartableBooking,
  location?: TimeZoneLocation | null
): RentalStart => {
  const { timeZone, source } = timeZoneFor(location);
  const date = calendarDateOf(new Date(booking.startDate));
  const clock = parseClockTime(booking.pickupTimeFrom);

  return {
    at: instantFromParts(
      {
        ...date,
        hour: clock?.hour ?? CANCELLATION_POLICY.DEFAULT_HANDOVER_HOUR,
        minute: clock?.minute ?? 0,
      },
      timeZone
    ),
    timeZone,
    timeZoneSource: source,
    clockSource: clock ? "pickup_time" : "default_hour",
  };
};

/**
 * When the scheduled rental actually ends, as an instant. The mirror of `rentalStartsAt`.
 *
 * Same two halves and the same trap: the calendar date comes from `endDate` read in UTC, and the
 * time of day from `pickupTimeTo` read in the **listing's** zone. `endDate` is 00:00 UTC on 18 of
 * 23 bookings, so reading it as an instant ends the rental 19:00 the evening *before* its last day
 * in Montreal — which would pay the owner, and move the booking to `awaiting_return`, while the
 * renter still has the item for another day. That is DO-NOT #16 at the far end of the rental.
 *
 * `pickupTimeTo` is the same 12-hour format as `pickupTimeFrom` ("06:00 PM"), so it goes through
 * `parseClockTime` for the same reason: `parseInt("06:00 PM")` is six, and six in the morning is
 * not when anybody returns a drill.
 */
export const rentalEndsAt = (
  booking: EndableBooking,
  location?: TimeZoneLocation | null
): RentalEnd => {
  const { timeZone, source } = timeZoneFor(location);
  const date = calendarDateOf(new Date(booking.endDate));
  const clock = parseClockTime(booking.pickupTimeTo);

  return {
    at: instantFromParts(
      {
        ...date,
        hour: clock?.hour ?? CANCELLATION_POLICY.DEFAULT_RETURN_HOUR,
        minute: clock?.minute ?? CANCELLATION_POLICY.DEFAULT_RETURN_MINUTE,
      },
      timeZone
    ),
    timeZone,
    timeZoneSource: source,
    clockSource: clock ? "pickup_time" : "default_hour",
  };
};

/**
 * Which tier a cancellation this many hours before the start falls into.
 *
 * The boundaries are closed downwards, which is how the client's table reads: "more than 48h" is
 * strict, so exactly 48 hours is the 50% band, and "24–48h" includes 24 while "under 24h" excludes
 * it. A rental that has already started is `none` — there is nothing left to cancel out of.
 */
export const tierForHoursBeforeStart = (hours: number): CancellationTier => {
  if (hours > CANCELLATION_POLICY.FULL_REFUND_HOURS) return "full";
  if (hours >= CANCELLATION_POLICY.PARTIAL_REFUND_HOURS) return "partial";
  return "none";
};

// ── the money ───────────────────────────────────────────────────────────────────────────────────

const centsOf = (value: unknown): number => Math.round(Number(value ?? 0) * 100);

export interface StoredPricing {
  model?: string;
  taxBase?: string;
  currency?: string;
  basePrice?: number;
  discountAmount?: number;
  rentalAmount?: number;
  deliveryFee?: number;
  serviceFee?: number;
  totalAmount?: number;
  taxTotal?: number;
  renterFee?: { amount?: number; taxTotal?: number };
  ownerPayout?: { amount?: number };
}

/**
 * The four renter-paid components, in integer cents, plus what of it is the owner's.
 *
 * `ownerRentalShareCents` excludes delivery deliberately: delivery passes through to the owner in
 * full under both models, so separating it is what lets a partial refund scale the owner's rental
 * share without touching the pass-through.
 */
interface PaidComponents {
  rentalCents: number;
  deliveryCents: number;
  feeCents: number;
  renterTaxCents: number;
  paidCents: number;
  ownerRentalShareCents: number;
  taxBase: string;
  currency: string;
  /** Whether the four components add up to the total the renter was charged. See `apportionable`. */
  reconciles: boolean;
}

const componentsOf = (pricing: StoredPricing | undefined | null): PaidComponents => {
  const p = pricing ?? {};
  const rentalCents =
    p.rentalAmount !== undefined
      ? centsOf(p.rentalAmount)
      : centsOf(p.basePrice) - centsOf(p.discountAmount);
  const deliveryCents = centsOf(p.deliveryFee);
  // `renterFee.amount` under both current models; `serviceFee` is the same number under a name
  // older clients still render, and the only thing a pre-2026-09 booking has.
  const feeCents = centsOf(p.renterFee?.amount ?? p.serviceFee);
  const renterTaxCents = centsOf(p.renterFee?.taxTotal);
  const paidCents = centsOf(p.totalAmount);
  const ownerPayoutCents = centsOf(p.ownerPayout?.amount);

  return {
    rentalCents,
    deliveryCents,
    feeCents,
    renterTaxCents,
    paidCents,
    ownerRentalShareCents: Math.max(0, ownerPayoutCents - deliveryCents),
    taxBase: String(p.taxBase ?? "fees_only"),
    currency: String(p.currency ?? PRICING.CURRENCY),
    reconciles:
      p.ownerPayout?.amount !== undefined &&
      rentalCents + deliveryCents + feeCents + renterTaxCents === paidCents,
  };
};

export interface RefundSplit {
  rentalCents: number;
  deliveryCents: number;
  feeCents: number;
  taxCents: number;
  totalCents: number;
}

export interface RetainedSplit {
  /** What the owner keeps, which is what the payout job must transfer for a cancelled booking. */
  ownerCents: number;
  /**
   * Everything retained that is not the owner's: Atussa's commission and renter fee, plus any tax
   * still to be remitted. Computed as the residual on purpose, so `ownerCents + platformCents`
   * always equals the retained total to the cent however the rounding falls.
   */
  platformCents: number;
  totalCents: number;
}

/**
 * Refunding `rentalRefundCents` of the rental and `deliveryRefundCents` of the delivery, what is
 * left and whose is it.
 *
 * The owner's retained share scales linearly with the retained rental. That is exactly what "50%"
 * means, it is correct at both ends (a full refund leaves the owner nothing, no refund leaves them
 * their whole payout), and it needs no model branch because `ownerRentalShareCents` already encodes
 * whichever commission and tax treatment priced the booking.
 */
const retainedFor = (
  paid: PaidComponents,
  refund: RefundSplit
): RetainedSplit => {
  const retainedRentalCents = paid.rentalCents - refund.rentalCents;
  const retainedDeliveryCents = paid.deliveryCents - refund.deliveryCents;
  const totalCents = Math.max(0, paid.paidCents - refund.totalCents);

  const ownerFromRental =
    paid.rentalCents > 0
      ? Math.round((paid.ownerRentalShareCents * retainedRentalCents) / paid.rentalCents)
      : 0;
  // Clamped so a legacy row with an inconsistent breakdown cannot produce a negative platform
  // share, which would read as Atussa owing money it was never paid.
  const ownerCents = Math.min(Math.max(0, ownerFromRental + retainedDeliveryCents), totalCents);

  return { ownerCents, platformCents: totalCents - ownerCents, totalCents };
};

const noRefund = (): RefundSplit => ({
  rentalCents: 0,
  deliveryCents: 0,
  feeCents: 0,
  taxCents: 0,
  totalCents: 0,
});

/**
 * The tax to return when `rentalRefund + deliveryRefund + feeRefund` of the taxable base comes back.
 *
 * Decision 1 at the top of this file. Under `fees_only` the taxable base was the fee alone, which is
 * non-refundable inside 48 hours, so a partial refund returns no tax at all — not an oversight.
 */
const taxRefundFor = (
  paid: PaidComponents,
  refunded: { rentalCents: number; deliveryCents: number; feeCents: number }
): number => {
  if (paid.renterTaxCents <= 0) return 0;

  const [base, refundedBase] =
    paid.taxBase === "renter_total"
      ? [
          paid.rentalCents + paid.deliveryCents + paid.feeCents,
          refunded.rentalCents + refunded.deliveryCents + refunded.feeCents,
        ]
      : [paid.feeCents, refunded.feeCents];

  if (base <= 0) return 0;
  return Math.min(paid.renterTaxCents, Math.round((paid.renterTaxCents * refundedBase) / base));
};

export interface CancellationQuote {
  tier: CancellationTier;
  /** The reconstructed start instant, and how much of it was inferred. */
  startsAt: Date;
  startsAtLocal: string;
  /**
   * Which zone `startsAt` should be *shown* in — the listing's, not the reader's.
   *
   * `startsAt` above is already a machine-readable instant, so a client has had everything it needs
   * to format the date itself all along; what it could not know is that a rental's clock is the
   * listing's local time rather than the phone's. `startsAtLocal` is a formatted **English** string
   * and stays one for the deployed app, but a date formatted on the server has already chosen a
   * language — the same mistake `i18n.dates` exists to prevent in notifications — so a client
   * should format `startsAt` in this zone instead.
   */
  startsAtTimeZone: string;
  /** The conditions as codes, for a client that writes its own copy. See `conditions`. */
  conditionCodes: CancellationConditionCode[];
  timeZone: string;
  timeZoneSource: TimeZoneSource;
  clockSource: RentalStart["clockSource"];
  /** Negative once the rental has started. Rounded to two decimals; the tier uses the exact value. */
  hoursUntilStart: number;
  currency: string;
  /** What the renter actually paid, in cents. Zero for an unpaid booking. */
  paidCents: number;
  /**
   * False when there is no money to give back — an unpaid booking — or when the stored breakdown
   * cannot be apportioned. A quote is still returned either way, so the app can show the conditions.
   */
  refundable: boolean;
  /**
   * Whether the breakdown's components add up to what the renter was charged. A pre-2026-09 booking
   * folded a $100 security deposit into its total and carries no owner split, so its parts do not
   * reconcile and a 50% tier cannot be computed honestly. A **full** refund still can: it is the
   * whole total, no apportionment needed.
   */
  apportionable: boolean;
  refund: RefundSplit;
  retained: RetainedSplit;
  /**
   * The rest of the rental the owner may voluntarily approve — the "other 50%" in the client's
   * table. Zero in the other two tiers: nothing is left to ask for after a full refund, and the
   * under-24h tier gives the renter no automatic claim to ask against.
   */
  ownerApprovableCents: number;
  conditions: string[];
}

export interface QuoteInput {
  booking: StartableBooking & {
    pricing?: StoredPricing | null;
    paymentStatus?: string | null;
  };
  location?: TimeZoneLocation | null;
  now?: Date;
}

/**
 * Payment states in which the renter's money has actually been taken.
 *
 * `paid_out` belongs here and is the one most easily left out: a booking whose owner has been paid
 * is emphatically paid. Checking only for `"paid"` is what made the owner-cancellation refund skip
 * silently once the payout job existed.
 */
export const PAID_PAYMENT_STATUSES: readonly string[] = [
  "paid",
  "payout_pending",
  "payout_initiated",
  "paid_out",
  /**
   * **A partial refund does not un-pay a booking**, and leaving it off this list told the renter
   * their paid rental "has not been paid for" the moment any money came back.
   *
   * Reported by the app team on 2026-12-17: owner approves $25 of a $132.22 rental, the renter asks
   * for a further refund, and the answer is *"This booking has not been paid for"* — which is not
   * merely the wrong message, it is a false statement about their own money, on the one screen
   * where they are already unhappy. The cap logic underneath it was right all along and never got
   * the chance to say "the most you can ask for is $X".
   *
   * **`refunded` is deliberately absent.** A fully refunded booking has had its money returned;
   * there is nothing left to ask for, and treating it as paid would invite a second refund against
   * a balance of zero.
   */
  "partially_refunded",
];

/** Whether the renter's money has been taken. One predicate, so no caller has to cast. */
export const isPaidStatus = (value: unknown): boolean =>
  typeof value === "string" && PAID_PAYMENT_STATUSES.includes(value);

/**
 * The conditions to show a renter **before** they book and again before they cancel, which the
 * client asks for explicitly. One wording, served by the API, so three clients cannot drift.
 */
export const cancellationConditions = (): string[] => [
  `Cancel more than ${CANCELLATION_POLICY.FULL_REFUND_HOURS} hours before the rental starts and you are refunded in full, including fees and taxes.`,
  `Cancel between ${CANCELLATION_POLICY.PARTIAL_REFUND_HOURS} and ${CANCELLATION_POLICY.FULL_REFUND_HOURS} hours before the start and ${CANCELLATION_POLICY.PARTIAL_REFUND_PERCENT}% of the rental is refunded automatically. The service fee is not refundable. The owner may choose to approve the rest.`,
  `Cancel less than ${CANCELLATION_POLICY.PARTIAL_REFUND_HOURS} hours before the start and no refund is due.`,
  "Times are measured against the listing's local time zone.",
];

/**
 * The same four conditions as **codes and numbers**, so the client writes the sentence.
 *
 * `conditions` above is English, and stays English: it is returned by `POST /bookings/quote` and the
 * cancellation quote, both of which a French renter reads. The app reported a French dialog with
 * English policy lines (their finding C) and asked for either a translated string or structured
 * data — and said the structured form is better because then they control the wording.
 *
 * **They are right, and for a reason beyond convenience.** A translated sentence puts the policy's
 * wording in two places: here and in the app's own copy for every other screen that explains
 * cancellation. Those drift, and a refund policy that says one thing on the quote screen and another
 * in the help page is worse than one written only in English. Codes and numbers have one source for
 * the *rule* and one source for the *words*.
 *
 * `conditions` is kept beside this, unchanged, because the deployed app reads it today and removing
 * it would blank the dialog on every installed copy until they ship.
 */
export interface CancellationConditionCode {
  /** `full_refund_over_48h`, `partial_refund_24_48h`, `no_refund_under_24h`, `listing_timezone`. */
  code: string;
  /** Everything the sentence needs, so the client never hardcodes a threshold we can change. */
  params: Record<string, number>;
}

export const cancellationConditionCodes = (): CancellationConditionCode[] => [
  {
    code: "full_refund_over_48h",
    params: { hours: CANCELLATION_POLICY.FULL_REFUND_HOURS },
  },
  {
    code: "partial_refund_24_48h",
    params: {
      fromHours: CANCELLATION_POLICY.PARTIAL_REFUND_HOURS,
      toHours: CANCELLATION_POLICY.FULL_REFUND_HOURS,
      percent: CANCELLATION_POLICY.PARTIAL_REFUND_PERCENT,
    },
  },
  {
    code: "no_refund_under_24h",
    params: { hours: CANCELLATION_POLICY.PARTIAL_REFUND_HOURS },
  },
  { code: "listing_timezone", params: {} },
];

/**
 * The whole policy decision for one booking, at one moment, as numbers.
 *
 * Deliberately pure: it reads nothing, writes nothing and calls nothing external, so the same
 * function answers `GET /bookings/:id/cancellation-quote` for a renter deciding whether to cancel
 * and decides what the cancellation itself actually refunds. A quote the renter is shown and a
 * refund computed somewhere else is how the two come to disagree.
 */
export const quoteCancellation = (input: QuoteInput): CancellationQuote => {
  const now = input.now ?? new Date();
  const start = rentalStartsAt(input.booking, input.location);
  const exactHours = (start.at.getTime() - now.getTime()) / 3_600_000;
  const tier = tierForHoursBeforeStart(exactHours);

  const paid = componentsOf(input.booking.pricing);
  const isPaid = isPaidStatus(input.booking.paymentStatus);

  const base = {
    tier,
    startsAt: start.at,
    startsAtLocal: formatInZone(start.at, start.timeZone),
    startsAtTimeZone: start.timeZone,
    timeZone: start.timeZone,
    timeZoneSource: start.timeZoneSource,
    clockSource: start.clockSource,
    hoursUntilStart: Math.round(exactHours * 100) / 100,
    currency: paid.currency,
    paidCents: isPaid ? paid.paidCents : 0,
    apportionable: paid.reconciles,
    conditions: cancellationConditions(),
    conditionCodes: cancellationConditionCodes(),
  };

  if (!isPaid || paid.paidCents <= 0) {
    // Nothing was charged, so nothing can come back — but the tier is still the truth about where
    // this cancellation falls, and the app shows the conditions from it.
    return {
      ...base,
      refundable: false,
      refund: noRefund(),
      retained: { ownerCents: 0, platformCents: 0, totalCents: 0 },
      ownerApprovableCents: 0,
    };
  }

  if (tier === "full") {
    /**
     * The whole total, taken from `totalAmount` rather than summed from the parts.
     *
     * That is what the renter was charged and what Stripe will refund, and it is right even for a
     * breakdown whose components do not reconcile — which is precisely the booking a sum would get
     * wrong. The parts are still reported, for the ledger and for the owner's statement.
     */
    const refund: RefundSplit = {
      rentalCents: paid.rentalCents,
      deliveryCents: paid.deliveryCents,
      feeCents: paid.feeCents,
      taxCents: paid.renterTaxCents,
      totalCents: paid.paidCents,
    };
    return {
      ...base,
      refundable: true,
      refund,
      retained: { ownerCents: 0, platformCents: 0, totalCents: 0 },
      ownerApprovableCents: 0,
    };
  }

  if (tier === "partial") {
    if (!paid.reconciles) {
      // A 50% split of a breakdown that does not add up is a guess wearing a number. Refuse it and
      // say so; support can refund by hand with the full admin path.
      return {
        ...base,
        refundable: false,
        refund: noRefund(),
        retained: retainedFor(paid, noRefund()),
        ownerApprovableCents: 0,
      };
    }

    const pct = CANCELLATION_POLICY.PARTIAL_REFUND_PERCENT;
    const rentalCents = Math.round((paid.rentalCents * pct) / 100);

    /**
     * **Atussa's own cut is pro-rated too, since §1.2** — it used to be retained in full here.
     *
     * Their worked example is the whole specification: on a $100 rental the renter gets **$57.50**
     * back, the owner keeps **$42.50** and **Atussa keeps $15**. Those three add to $115, the
     * pre-tax total under the November model ($100 rental + $15 markup), so Atussa is keeping half
     * of its $30 cut rather than all of it. Before this, the markup was refunded at 0% and Atussa
     * retained $22.50 of a cancelled rental — more, proportionally, than on one that went ahead.
     *
     * The rule is now one line: **the same percentage of every part**. The tax follows on its own,
     * because `taxRefundFor` pro-rates against whatever base is being refunded, so including the
     * fee here is the only change the tax needs.
     *
     * **Delivery stays refunded in full**, which is the one part this does not pro-rate. That is a
     * deliberate reading rather than an oversight: a delivery fee pays for a journey, and in the
     * 24–48 hour window the journey has not been made. Their example carries no delivery, so it
     * does not settle the question, and halving it would charge a renter for a trip nobody took.
     * Flagged to the client.
     *
     * **It applies to a 2026-09 booking as well**, even though §1.2 was written against the new
     * pricing. The tier percentages are cancellation *policy*, not pricing, and they are not stored
     * on the booking — only the breakdown is. Keying one policy off the other model would add a
     * second versioning axis nobody asked for, and this direction is the generous one.
     */
    const feeCents = Math.round((paid.feeCents * pct) / 100);
    const parts = { rentalCents, deliveryCents: paid.deliveryCents, feeCents };
    const taxCents = taxRefundFor(paid, parts);
    const refund: RefundSplit = {
      ...parts,
      taxCents,
      totalCents: rentalCents + paid.deliveryCents + feeCents + taxCents,
    };

    return {
      ...base,
      refundable: refund.totalCents > 0,
      refund,
      retained: retainedFor(paid, refund),
      ownerApprovableCents: paid.rentalCents - rentalCents,
    };
  }

  // Under 24 hours: nothing is refunded and the price stays allocated exactly as it was agreed.
  return {
    ...base,
    refundable: false,
    refund: noRefund(),
    retained: retainedFor(paid, noRefund()),
    ownerApprovableCents: 0,
  };
};

/**
 * Re-runs the retained split when a further `extraRentalRefundCents` of the rental is given back.
 *
 * Used by both halves of the voluntary-refund flow: an owner approving "the other 50%" after a
 * 24–48h cancellation, and an owner approving an early-return request. One arithmetic for both, so
 * the owner's share and Atussa's cannot be computed two different ways.
 */
export const retainedAfterFurtherRefund = (
  pricing: StoredPricing | undefined | null,
  alreadyRefunded: RefundSplit,
  extraRentalRefundCents: number
): { refund: RefundSplit; retained: RetainedSplit } => {
  const paid = componentsOf(pricing);
  const rentalCents = Math.min(
    paid.rentalCents,
    alreadyRefunded.rentalCents + Math.max(0, extraRentalRefundCents)
  );
  const parts = {
    rentalCents,
    deliveryCents: alreadyRefunded.deliveryCents,
    feeCents: alreadyRefunded.feeCents,
  };
  const taxCents = taxRefundFor(paid, parts);
  const refund: RefundSplit = {
    ...parts,
    taxCents,
    totalCents: Math.min(paid.paidCents, rentalCents + parts.deliveryCents + parts.feeCents + taxCents),
  };
  return { refund, retained: retainedFor(paid, refund) };
};

/**
 * What is left of the renter's money that an owner could still choose to give back.
 *
 * Takes the whole `RefundSplit` rather than one total on purpose. The base here is tax-exclusive —
 * rental plus delivery — and subtracting a tax-inclusive total from it would quietly shrink the
 * remainder by the tax already returned, which is the sort of unit mismatch that produces a cap
 * nobody can account for.
 *
 * The renter-side fee and its tax stay out of a voluntary refund: that is Atussa's charge, not the
 * owner's to give away, and the policy already calls it non-refundable inside 48 hours.
 */
/**
 * What section 4 says a claim is probably worth - **a suggestion for an administrator, never an
 * automatic refund.**
 *
 * That distinction is the whole design. Their rule for "not handed over" is unconditional ("100%
 * back"), but the claim is the renter's unverified word: a renter who used the item for three days
 * and then says it was never handed over would be refunded in full by a rule that trusts the input.
 * Their own brief says *"Atussa checks the proof"*, and this codebase already declined to refund on
 * an unchecked claim once - section 7.3's renter half was deliberately left for this phase for
 * exactly that reason. So the figure is computed, explained, and put in front of a human.
 *
 * `basis` is the sentence the administrator reads. It exists because a number with no reasoning
 * beside it is a number somebody will either rubber-stamp or distrust.
 */
export interface ClaimRemedy {
  /** The suggested refund to the renter, in integer cents. */
  refundCents: number;
  /** Why, in a sentence, for the admin screen. */
  basis: string;
  /** Set for a mid-rental breakdown: the days the renter did not get. */
  unusedDays?: number;
  /**
   * False when the stored breakdown's parts do not add up to what the renter was charged, which is
   * the shape of every pre-2026-09 booking. A proportional split of such a total is meaningless -
   * half of a total containing a $100 security deposit is not half a rental - so the suggestion is
   * zero and the administrator is told to work it out by hand.
   */
  apportionable: boolean;
}

export interface ClaimRemedyInput {
  pricing: StoredPricing | undefined | null;
  stage: "at_pickup" | "during_rental" | "after_return";
  reason: string;
  /** The rental's agreed length in days, for the pro-rata. */
  totalDays?: number | null;
  /** Whole days the renter actually had the item before it failed. */
  usedDays?: number | null;
}

export const claimRemedyFor = (input: ClaimRemedyInput): ClaimRemedy => {
  const paid = componentsOf(input.pricing);

  if (!paid.reconciles) {
    return {
      refundCents: 0,
      basis:
        "This booking's stored breakdown does not add up to what the renter was charged, so no " +
        "proportion of it can be computed. Decide the amount by hand.",
      apportionable: false,
    };
  }

  /**
   * At pickup, the rental never started, so the whole of what the renter paid comes back - fee,
   * delivery and taxes included. Delivery goes back here, unlike the mid-rental case below, because
   * a handover that did not happen means the journey bought nothing.
   */
  if (input.stage === "at_pickup") {
    return {
      refundCents: paid.paidCents,
      basis:
        input.reason === "not_handed_over"
          ? "The item was never handed over, so the rental did not start: their section 4.1 is " +
            "unconditional at 100% of everything the renter paid."
          : "Raised at pickup, so the rental had not started. Their section 4.1 calls a " +
            "not-as-described claim case by case - 100% is the starting point, not the answer.",
      apportionable: true,
    };
  }

  if (input.stage === "during_rental") {
    const total = Math.max(1, Math.floor(Number(input.totalDays ?? 0)) || 1);
    const used = Math.min(total, Math.max(0, Math.floor(Number(input.usedDays ?? 0))));
    const unused = total - used;

    if (unused <= 0) {
      return {
        refundCents: 0,
        basis:
          "The rental had already run its full length by the time this was raised, so there are " +
          "no unused days to refund. Any remedy here is a damage or quality argument, not a " +
          "pro-rata one.",
        unusedDays: 0,
        apportionable: true,
      };
    }

    /**
     * The same percentage across rental, fee and tax - A3's rule, and the reason that rule is one
     * line: `taxRefundFor` pro-rates against whatever base is being refunded, so the tax follows
     * on its own without a second calculation to keep in step.
     *
     * **Delivery is deliberately not refunded**, which is the opposite of the cancellation tiers
     * and for the opposite reason. There, delivery comes back in full because the journey has not
     * been made. Here it has: the item was delivered and then failed. Refunding the trip would
     * charge the owner for a journey they completed.
     */
    const rentalCents = Math.round((paid.rentalCents * unused) / total);
    const feeCents = Math.round((paid.feeCents * unused) / total);
    const parts = { rentalCents, deliveryCents: 0, feeCents };
    const taxCents = taxRefundFor(paid, parts);

    return {
      refundCents: rentalCents + feeCents + taxCents,
      basis:
        `It failed after ${used} of ${total} day(s), so ${unused} day(s) went unused. That ` +
        "proportion of the rental, the Atussa fee and the tax on them comes back. Delivery does " +
        "not: the journey was made.",
      unusedDays: unused,
      apportionable: true,
    };
  }

  /**
   * After the return there is nothing to refund from the rental payment. The rental happened; the
   * argument is about damage, and damage is settled from the **deposit**, which is a separate
   * authorization. Suggesting a rental refund here would be the wrong pot.
   */
  return {
    refundCents: 0,
    basis:
      "Raised after the return, so the rental itself is not in question. Settle this from the " +
      "deposit hold, up to the amount claimed and never above the hold.",
    apportionable: true,
  };
};

export const refundableRemainderCents = (
  pricing: StoredPricing | undefined | null,
  alreadyRefunded: RefundSplit
): number => {
  const paid = componentsOf(pricing);
  const spent = Math.max(0, alreadyRefunded.rentalCents) + Math.max(0, alreadyRefunded.deliveryCents);
  return Math.max(0, paid.rentalCents + paid.deliveryCents - spent);
};
