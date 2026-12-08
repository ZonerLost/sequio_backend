import mongoose, { Document, Schema } from "mongoose";

/**
 * The listing moderation queue — the one thing three separate notes in CLAUDE.md all point at as
 * "the real answer", and which this codebase did not have.
 *
 * ## Why a queue rather than more rules
 *
 * `placeInTaxonomy` is binary: a listing is `allowed` or it is refused with a 422. That is correct
 * for the cases it is certain about — a declared `prohibited` item type, or a title that
 * unambiguously resolves to one above `ENFORCEMENT_CONFIDENCE`. It leaves two gaps that no amount
 * of extra matching can close:
 *
 * 1. **The classifier was suspicious but not certain.** A title that resolves to a prohibited type
 *    *ambiguously*, or at 0.45 because the only thing that matched was a brand, is deliberately not
 *    refused — "refusing someone's listing because Kärcher scored 0.45 would be a false accusation
 *    dressed as policy". But it is exactly the case a human should see.
 * 2. **Nothing matched at all.** The client's alias table is a *search* table and contains no words
 *    for the three prohibited types, so a listing titled "Blue car" is not caught while "booster
 *    seat" is. CLAUDE.md is explicit that broadening the aliases is the wrong fix: "car" would
 *    refuse car jacks, roof boxes and car vacuums, and a refusal has no override path.
 *
 * Plus the housekeeping case: **5 live listings have no taxonomy at all** and no backfill can place
 * them (three "Nike Jordan Jacket", one "product new", one "Jacket"). They need a human to file
 * them, and until now there was nowhere for that to happen.
 *
 * ## Four rules this gets its authority from
 *
 * - **A queued listing stays visible.** This is a review queue, not pre-moderation. Holding every
 *   unplaced listing out of public view would hide the 5 that exist today plus every future one the
 *   classifier cannot place — a silent outage of exactly the shape that hid 10 of 23 listings when
 *   `isPaused` was filtered as `false` (DO-NOT #13). Nothing here weakens the existing hard
 *   refusals; a declared prohibited type is still a 422 at creation and never reaches the queue.
 * - **Queueing must never fail the owner's request.** Same reasoning as DO-NOT #8 for
 *   notifications: an owner must not be unable to publish because a moderation row would not write.
 *   Every enqueue is `.catch(() => {})` at the call site and this model is never on the critical path.
 * - **One pending row per item per reason.** Enforced by a unique partial index, not by a preceding
 *   read — an owner editing a title five times must not produce five identical review tasks, and
 *   the read-then-write version of that check is the race that let one boost credit buy two boosts.
 * - **A removal deactivates, it never deletes.** Bookings, reviews, chats and the eco ledger all
 *   reference items by id, and the catalogue's own rule is that nothing is ever deleted. Taking a
 *   listing down is `isActive: false` with the decision recorded beside it.
 */

/** Why a listing is in the queue. Each one is a different question for the reviewer. */
export const LISTING_REVIEW_REASONS = [
  /** No taxonomy could be derived. Needs filing, not judging — the 5 legacy rows. */
  "unplaced",
  /**
   * The classifier pointed at a `prohibited` or `under_review` type but was ambiguous or below
   * `ENFORCEMENT_CONFIDENCE`, so it was published rather than refused. Needs judging.
   */
  "possible_prohibited",
  /** A member used the §7.6 report button on the listing. */
  "reported",
  /** An administrator put it here by hand. */
  "manual",
] as const;
export type ListingReviewReason = (typeof LISTING_REVIEW_REASONS)[number];

/**
 * `pending` is the only open state. The three others are decisions, and a decided row is never
 * reopened — a second look is a new row, so the history of what was decided survives deciding
 * again. Same rule as `AccountAction` and the owner-cancellation review.
 */
export const LISTING_REVIEW_STATUSES = [
  "pending",
  /** Looked at, nothing wrong. The listing is untouched. */
  "approved",
  /** Filed into the taxonomy. Only reachable from `unplaced`. */
  "refiled",
  /** Taken down: `isActive: false` on the item, with the reason recorded. */
  "removed",
] as const;
export type ListingReviewStatus = (typeof LISTING_REVIEW_STATUSES)[number];

export interface IListingReview extends Document {
  item: mongoose.Types.ObjectId;
  /** Denormalised so the queue lists without populating, and survives the listing being edited. */
  itemTitle: string;
  owner: mongoose.Types.ObjectId;
  reason: ListingReviewReason;
  status: ListingReviewStatus;

  /**
   * What the machine thought, for `possible_prohibited`. Kept so a reviewer can see *why* it was
   * flagged — a row saying "possibly prohibited" with no evidence is not reviewable.
   */
  evidence: {
    suggestedItemType: string | null;
    confidence: number | null;
    ambiguous: boolean | null;
    /** The report that raised it, for `reported`. */
    report: mongoose.Types.ObjectId | null;
    note: string | null;
  };

  decidedBy: mongoose.Types.ObjectId | null;
  decidedAt: Date | null;
  /** Required on every decision. "We looked at it" is not a reviewable record. */
  decisionNote: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const ListingReviewSchema = new Schema<IListingReview>(
  {
    item: { type: Schema.Types.ObjectId, ref: "Item", required: true },
    itemTitle: { type: String, default: "" },
    owner: { type: Schema.Types.ObjectId, ref: "User", required: true },
    reason: { type: String, enum: LISTING_REVIEW_REASONS, required: true },
    status: { type: String, enum: LISTING_REVIEW_STATUSES, default: "pending" },
    evidence: {
      suggestedItemType: { type: String, default: null },
      confidence: { type: Number, default: null },
      ambiguous: { type: Boolean, default: null },
      report: { type: Schema.Types.ObjectId, ref: "UserReport", default: null },
      note: { type: String, default: null },
    },
    decidedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    decidedAt: { type: Date, default: null },
    decisionNote: { type: String, default: null },
  },
  { timestamps: true }
);

/**
 * One **pending** row per item per reason, in the index rather than in a preceding read.
 *
 * Partial on `status: "pending"` on purpose: once a row is decided it must stop blocking, or a
 * listing approved in March could never be queued again when it is reported in June. Same shape as
 * the refund-request index, which is partial on `pending` for the same reason.
 */
ListingReviewSchema.index(
  { item: 1, reason: 1 },
  { unique: true, partialFilterExpression: { status: "pending" } }
);
/** The queue itself: oldest pending first, optionally narrowed by reason. */
ListingReviewSchema.index({ status: 1, reason: 1, createdAt: 1 });
ListingReviewSchema.index({ owner: 1, createdAt: -1 });

export const ListingReviewModel = mongoose.model<IListingReview>(
  "ListingReview",
  ListingReviewSchema
);
