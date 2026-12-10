import mongoose, { Schema, Document } from "mongoose";

export type DisputeReason =
  | "item_damaged"
  | "item_not_returned"
  | "item_not_as_described"
  | "late_return"
  | "no_show"
  | "payment_issue"
  /**
   * Section 4.1: the item was never handed over. Distinct from `no_show`, which is somebody not
   * turning up - this is the owner arriving and the item not existing, or not being given. Their
   * rule for it is unconditional: **100% back**.
   */
  | "not_handed_over"
  /** Section 4.2: it broke mid-rental. Refunds the unused days pro-rata, not the whole rental. */
  | "stopped_working"
  | "other";

/**
 * **Which moment a claim was raised at** - section 4's three sub-sections, and the field that
 * decides the remedy.
 *
 * The same words mean different money at different points. "It is not as described" at pickup is a
 * rental that never started and can be refunded whole; the same complaint after the return is a
 * damage argument about a rental that happened. Without this field the remedy would have to be
 * inferred from the reason and the booking's status, which is the kind of derivation that is right
 * until a status changes under it.
 *
 * It is **optional**, because every dispute written before section 4 existed has no stage and
 * guessing one for them would invent a claim nobody filed (DO-NOT #13).
 */
export type ClaimStage = "at_pickup" | "during_rental" | "after_return";
export const CLAIM_STAGES: ClaimStage[] = ["at_pickup", "during_rental", "after_return"];

/**
 * Which reasons may be raised at which stage.
 *
 * `item_not_as_described` appears at two stages deliberately - it is a real complaint at pickup and
 * a different one during the rental, and the stage is what tells them apart.
 */
export const REASONS_BY_STAGE: Record<ClaimStage, DisputeReason[]> = {
  at_pickup: ["not_handed_over", "item_not_as_described"],
  during_rental: ["stopped_working", "item_not_as_described"],
  after_return: ["item_damaged", "item_not_returned", "late_return"],
};

/**
 * Stages at which an open claim **freezes the owner's payout for that booking**.
 *
 * Section 4.1's *"freezes the owner's payment"*. Deliberately per-booking rather than the
 * per-owner `User.payoutsFrozenAt` that section 7.5 uses: one disputed rental must not hold every
 * other rental's money, and an owner cleared of a pickup claim should never have noticed a hold on
 * their other earnings.
 *
 * `after_return` is **not** on this list, and that is the client's own rule rather than an
 * omission: section 3 says to pay the owner as soon as the rental ends *"without an additional 24-
 * or 48-hour claims waiting period"*, and a damage claim after the return is settled from the
 * **deposit**, which is a separate authorization on its own clock. Freezing the rental payment for
 * it would delay every owner over money that was never going to come out of that payment.
 */
export const PAYOUT_FREEZING_STAGES: ClaimStage[] = ["at_pickup", "during_rental"];

export type DisputeStatus =
  | "open"
  | "under_review"
  | "resolved_for_renter"
  | "resolved_for_owner"
  | "resolved_mutually"
  | "closed";

export interface IDispute extends Document {
  _id: mongoose.Types.ObjectId;
  booking: mongoose.Types.ObjectId;
  reportedBy: mongoose.Types.ObjectId;
  reportedAgainst: mongoose.Types.ObjectId;
  reason: DisputeReason;
  description: string;
  evidence: string[];
  status: DisputeStatus;
  adminNote?: string;
  resolvedBy?: mongoose.Types.ObjectId;
  resolvedAt?: Date;

  // -- Section 4: claims ----------------------------------------------------------------------

  /** Which of section 4's three moments this was raised at. Absent on every pre-section-4 row. */
  claimStage?: ClaimStage;

  /**
   * What the claimant is asking for, **in cents**. Only 4.3 carries one - an owner claiming damage
   * names a figure, capped by the deposit. A pickup claim does not: the remedy there is the rental
   * itself, which the booking already states, and letting a renter type their own refund would
   * invite a number nobody can honour.
   */
  amountClaimedCents?: number;

  /**
   * When the other party's reply is due. **48 hours**, raised from 24 by the client's own revision.
   *
   * Stored rather than derived, for the same reason a charge window is: the deadline a person was
   * told is the deadline that binds, and recomputing it from `createdAt` would move it if the
   * constant ever changed.
   */
  respondBy?: Date;

  /** The other party's answer. One only - this is a reply, not a thread. */
  response?: {
    text: string;
    at: Date;
    by: mongoose.Types.ObjectId;
    evidence?: string[];
  };

  /**
   * What Atussa decided, and what it moved. Written once, by an administrator.
   *
   * Both figures are recorded even when zero, because "decided, nothing owed" and "not yet decided"
   * are different states and a reader must be able to tell them apart.
   */
  outcome?: {
    /** Refunded to the renter from the rental payment, in cents. */
    refundCents: number;
    /** Captured from the deposit hold, in cents. */
    depositCapturedCents: number;
    inFavourOf: "renter" | "owner" | "split";
    note: string;
    decidedBy: mongoose.Types.ObjectId;
    decidedAt: Date;
    /** Set when the money could not be moved, so support has one place to look. */
    settlementError?: string;
  };

  createdAt: Date;
  updatedAt: Date;
}

const DisputeSchema = new Schema<IDispute>(
  {
    booking: { type: Schema.Types.ObjectId, ref: "Booking", required: true },
    reportedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    reportedAgainst: { type: Schema.Types.ObjectId, ref: "User", required: true },
    reason: {
      type: String,
      enum: [
        "item_damaged",
        "item_not_returned",
        "item_not_as_described",
        "late_return",
        "no_show",
        "payment_issue",
        "not_handed_over",
        "stopped_working",
        "other",
      ],
      required: true,
    },
    description: { type: String, required: true, trim: true, maxlength: 2000 },
    evidence: [{ type: String }],
    status: {
      type: String,
      enum: ["open", "under_review", "resolved_for_renter", "resolved_for_owner", "resolved_mutually", "closed"],
      default: "open",
    },
    adminNote: { type: String },
    resolvedBy: { type: Schema.Types.ObjectId, ref: "User" },
    resolvedAt: { type: Date },

    // Section 4. No `default` anywhere below: a default on a nested path materialises the whole
    // parent on every document, which is how a phantom `depositHold` appeared on all 25 bookings.
    claimStage: { type: String, enum: CLAIM_STAGES },
    amountClaimedCents: { type: Number, min: 0 },
    respondBy: { type: Date },
    response: {
      text: { type: String, maxlength: 2000 },
      at: { type: Date },
      by: { type: Schema.Types.ObjectId, ref: "User" },
      evidence: [{ type: String }],
    },
    outcome: {
      refundCents: { type: Number, min: 0 },
      depositCapturedCents: { type: Number, min: 0 },
      inFavourOf: { type: String, enum: ["renter", "owner", "split"] },
      note: { type: String, maxlength: 2000 },
      decidedBy: { type: Schema.Types.ObjectId, ref: "User" },
      decidedAt: { type: Date },
      settlementError: { type: String },
    },
  },
  { timestamps: true }
);

DisputeSchema.index({ reportedBy: 1, status: 1 });
// GET /disputes/my matches either side, so the second branch of that $or needs its own index.
DisputeSchema.index({ reportedAgainst: 1, status: 1 });
DisputeSchema.index({ booking: 1 });
DisputeSchema.index({ status: 1, createdAt: -1 }); // for admin

/**
 * The payout freeze's query: an open claim on a booking, at a stage that holds the money. Read on
 * every payout candidate, so it is worth an index even at today's volumes.
 */
DisputeSchema.index({ booking: 1, status: 1, claimStage: 1 }, { name: "claim_payout_freeze" });

/** The admin queue's "waiting on a reply, and overdue" view. */
DisputeSchema.index({ status: 1, respondBy: 1 }, { name: "claims_awaiting_response" });

/**
 * **One claim per booking per reporter per stage**, enforced by the index rather than a preceding
 * read - the race that let one boost credit buy two boosts.
 *
 * Per *stage* is the part that matters. The existing dispute rule
 * (`existsByBookingAndUser`) is one per booking per reporter **forever**, which is right for a
 * dispute and wrong for a claim: a renter whose pickup complaint was settled must still be able to
 * claim when the item breaks three days later. Those are two events about two different things, and
 * section 4 describes them as separate moments with separate remedies.
 *
 * Partial on `claimStage` existing, so it touches none of the 3 disputes written before section 4
 * (verified in production) - without that filter, every one of them would collide on a null stage and
 * the index would refuse to build.
 */
DisputeSchema.index(
  { booking: 1, reportedBy: 1, claimStage: 1 },
  {
    unique: true,
    partialFilterExpression: { claimStage: { $exists: true } },
    name: "one_claim_per_stage_per_reporter",
  }
);

export const DisputeModel = mongoose.model<IDispute>("Dispute", DisputeSchema);