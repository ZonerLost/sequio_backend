import mongoose, { Document, Schema } from "mongoose";

/**
 * "Request an extension" — section 3.
 *
 * *"Renter asks, owner accepts, extra days charged as a normal rental."*
 *
 * Deliberately the same shape as `RefundRequest`: one party asks, the other decides, and the request
 * carries the figures it was opened with so nobody has to recompute them later. That symmetry is
 * worth more than it looks — an owner looking at "they want two more days, that is $57.50" and a
 * renter looking at "$57.50" must be looking at the same number, and the only way to guarantee that
 * is to store it once.
 *
 * ## Why the price is frozen onto the request
 *
 * Extra days are *"charged as a normal rental"*, which means priced by `pricing.helper.ts` under the
 * model the **booking** was agreed at — not the current one. A rental made in September under the
 * 2026-09 model extends at 2026-09 prices, for the same reason a refund reads the stored breakdown:
 * the renter agreed to a deal, and extending it is not a new deal at new rates.
 *
 * It is also frozen against the owner raising their daily rate mid-rental, which they can do at any
 * time from the Add Item screen.
 */

export const EXTENSION_REQUEST_STATUSES = [
  "pending",
  "approved",
  "declined",
  /** The renter changed their mind before the owner answered. */
  "withdrawn",
  /**
   * The rental ended before the owner answered. Not a decline — nobody said no, the question simply
   * stopped being askable, and recording it as a decline would put a refusal on an owner's record
   * that they never made.
   */
  "expired",
] as const;
export type ExtensionRequestStatus = (typeof EXTENSION_REQUEST_STATUSES)[number];

export interface IExtensionRequest extends Document {
  _id: mongoose.Types.ObjectId;
  booking: mongoose.Types.ObjectId;
  renter: mongoose.Types.ObjectId;
  owner: mongoose.Types.ObjectId;
  item: mongoose.Types.ObjectId;

  /** The end the renter is asking for. The original end stays on the booking until approval. */
  requestedEndDate: Date;
  /** Days added, which is what the extra charge is computed from. */
  extraDays: number;

  /**
   * What the extra days cost, frozen at request time and **in cents**.
   *
   * Stored rather than recomputed so the owner's screen, the renter's screen and the charge all show
   * one figure. `breakdown` keeps the parts for the ledger and for an owner's statement.
   */
  extraCostCents: number;
  ownerEarningsCents: number;
  breakdown?: Record<string, number>;
  /** Which pricing model priced it — the booking's, not the current default. */
  pricingModel?: string;

  status: ExtensionRequestStatus;
  /** The renter's own words. Optional: an owner can usually guess why somebody wants longer. */
  message?: string;

  decidedBy?: mongoose.Types.ObjectId;
  decidedAt?: Date;
  /** The owner's reason, required on a decline so the renter is not refused in silence. */
  decisionNote?: string;

  /**
   * Set when approving would have pushed the deposit hold past what a single authorization can
   * cover, so the owner was warned (§2.3's reasoning applied to an extension).
   */
  exceedsDepositHoldWindow?: boolean;

  createdAt: Date;
  updatedAt: Date;
}

const ExtensionRequestSchema = new Schema<IExtensionRequest>(
  {
    booking: { type: Schema.Types.ObjectId, ref: "Booking", required: true },
    renter: { type: Schema.Types.ObjectId, ref: "User", required: true },
    owner: { type: Schema.Types.ObjectId, ref: "User", required: true },
    item: { type: Schema.Types.ObjectId, ref: "Item", required: true },

    requestedEndDate: { type: Date, required: true },
    extraDays: { type: Number, required: true, min: 1 },

    extraCostCents: { type: Number, required: true, min: 0 },
    ownerEarningsCents: { type: Number, required: true, min: 0 },
    breakdown: { type: Schema.Types.Mixed },
    pricingModel: { type: String },

    status: { type: String, enum: EXTENSION_REQUEST_STATUSES, default: "pending" },
    message: { type: String, maxlength: 1000 },

    decidedBy: { type: Schema.Types.ObjectId, ref: "User" },
    decidedAt: { type: Date },
    decisionNote: { type: String, maxlength: 1000 },

    exceedsDepositHoldWindow: { type: Boolean },
  },
  { timestamps: true }
);

ExtensionRequestSchema.index({ renter: 1, createdAt: -1 });
ExtensionRequestSchema.index({ owner: 1, status: 1, createdAt: -1 });
ExtensionRequestSchema.index({ booking: 1, createdAt: -1 });

/**
 * **One pending request per booking**, enforced by the index rather than by a preceding read.
 *
 * The service checks first too, and two taps on a slow connection both pass that check — which is
 * the race that let one boost credit buy two boosts. Partial on `pending`, so a withdrawn or
 * declined request does not bar asking again: a renter whose first ask was refused may reasonably
 * ask for one day instead of three.
 */
ExtensionRequestSchema.index(
  { booking: 1 },
  {
    unique: true,
    partialFilterExpression: { status: "pending" },
    name: "one_pending_extension_per_booking",
  }
);

export const ExtensionRequestModel = mongoose.model<IExtensionRequest>(
  "ExtensionRequest",
  ExtensionRequestSchema
);
