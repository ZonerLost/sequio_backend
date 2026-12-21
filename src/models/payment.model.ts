import mongoose, { Schema, Document } from "mongoose";

/**
 * `authorized` means the card is held and nothing has been taken --- section 0's middle window.
 *
 * It sits between `pending` and `completed` and both of those still mean what they did: `pending`
 * is an intent nobody has confirmed, `completed` is money that moved. The unique partial index is
 * on `completed` alone, so an authorized row does not reserve the slot and the capture that follows
 * still claims it.
 */
export type PaymentStatus = "pending" | "authorized" | "completed" | "failed" | "refunded";

/**
 * How the renter's card was charged, which decides when and how the owner gets paid.
 *
 * - `destination`: a destination charge. The owner's share transferred at capture — there is
 *   nothing left to pay out, and a refund reverses it with `reverse_transfer`.
 * - `platform`: separate charges and transfers. The money is in Atussa's balance and the owner is
 *   paid later by the `release-owner-payouts` job. A refund here does **not** reverse anything.
 *
 * **A missing value means `destination`.** Every payment written before November 2026 was a
 * destination charge, and a schema default applies to new documents only (DO-NOT #13). Read it with
 * `chargeModelOf()` and never filter on `{ chargeModel: "destination" }`.
 */
export type ChargeModel = "destination" | "platform";
export type PaymentMethod = "apple_pay" | "google_pay" | "credit_card" | "debit_card";

export interface IPaymentMethodCard {
  last4: string;
  brand: string;
  expiryMonth: number;
  expiryYear: number;
}

export interface ISavedPaymentMethod extends Document {
  _id: mongoose.Types.ObjectId;
  user: mongoose.Types.ObjectId;
  /**
   * The Stripe payment method this row actually refers to.
   *
   * **Without this a saved card is decorative.** Until section 0's third window needed one, this
   * collection held only `last4`, `brand` and an expiry — strings the client supplied, that nothing
   * verified and that could not be charged. A renter "saving a card" saved a label. Charging one at
   * −48h with nobody present needs the id Stripe knows it by, plus the customer it is attached to.
   *
   * Optional, because every row written before this has no id and never will. Absent means
   * display-only (DO-NOT #13: absent is unknown, not false) — check it before trying to charge.
   */
  stripePaymentMethodId?: string;
  type: PaymentMethod;
  label: string;
  card?: IPaymentMethodCard;
  isDefault: boolean;
  createdAt: Date;
}

export interface IPayment extends Document {
  _id: mongoose.Types.ObjectId;
  booking: mongoose.Types.ObjectId;
  payer: mongoose.Types.ObjectId;
  payee: mongoose.Types.ObjectId;
  /** The saved method this was paid with, when the client names one. */
  paymentMethod?: mongoose.Types.ObjectId;
  amount: number;
  currency: string;
  method: PaymentMethod;
  status: PaymentStatus;
  // Mobile app sends this after processing payment natively
  externalReference?: string; // Apple Pay / Google Pay transaction ID
  receiptUrl?: string;
  refundedAt?: Date;
  refundReason?: string;
  /**
   * How much of this payment has been refunded so far, **in dollars like `amount`**.
   *
   * Dollars, not cents, deliberately: the number a reader compares it to is `amount`, a few lines
   * up, and one model holding the same quantity in two units is how a 100x error gets written.
   * Every calculation is done in integer cents and converted here at the boundary.
   *
   * It accumulates, because a booking can be refunded more than once now: half the rental on a
   * 24–48h cancellation, then the other half if the owner approves it. A **partial** refund leaves
   * `status` as `completed` — the payment is still the one completed payment for that booking, and
   * flipping it to `refunded` would free the unique index and let the booking take a second one.
   */
  refundedAmount?: number;
  stripePaymentIntentId?: string;
  stripeClientSecret?: string;
  stripeTransferId?: string;
  stripeRefundId?: string;

  /** Which charge model moved this money. Absent means `destination` — see ChargeModel. */
  chargeModel?: ChargeModel;
  /** The charge the funds came from, needed as a transfer's `source_transaction`. */
  stripeChargeId?: string;
  /**
   * Claimed by the payout job before it calls Stripe, so a retry inside one run cannot transfer
   * twice. Set back to null if the attempt fails, which is what lets the next tick retry.
   */
  payoutInitiatedAt?: Date | null;
  /** When the transfer to the owner actually succeeded. */
  payoutAt?: Date;
  /** The last payout failure, kept so a stuck payout is visible rather than silent. */
  payoutError?: string;
  payoutAttempts?: number;
  /**
   * ## The deferred charge, section 0's middle window
   *
   * A booking made 48 hours to 7 days before its start is **authorized** now and captured at −48h.
   * These four fields are what makes that state readable, and there is deliberately **no new
   * `status` value** for it: three codebases filter on `status`, and adding a fifth string they do
   * not know would have the app treat an authorized booking as neither pending nor paid. The row
   * stays `pending` until the capture succeeds, exactly as an unconfirmed charge does, and the
   * authorization is visible through these timestamps instead. Same reasoning as `payout_pending`
   * and `payout_initiated` being left unwritten on purpose.
   *
   * **`captureDueAt` is the job's only input.** It must not re-derive the window: by the time a
   * capture is due the booking is inside 48 hours, so `chargeWindowFor` would call it `immediate`
   * and the job would find nothing to do.
   */
  /**
   * Claimed by the capture job before it calls Stripe, so two ticks cannot both capture one card.
   * Set back to null on a retryable failure, which is what lets the next tick try again — the same
   * contract as `payoutInitiatedAt`. An `$inc` of an attempt counter is NOT a claim: both writers
   * match and both proceed.
   */
  captureInitiatedAt?: Date | null;
  /**
   * True when this row is section 0's **third** window: a booking too far out to hold, whose card
   * was saved instead and is charged off-session at −48h.
   *
   * It is an explicit flag rather than "has a `captureDueAt` and no intent", because a row can lack
   * an intent for other reasons — an abandoned attempt, a failure before Stripe was reached — and
   * none of those should be charged against a stored card by a background job.
   */
  savedCardCharge?: boolean;
  /** The stored card this row will be charged against. Only set for `savedCardCharge`. */
  chargePaymentMethodId?: string;
  /**
   * The card this payment was actually made with, saved by `setup_future_usage` so the **security
   * deposit** can be held against it afterwards.
   *
   * Read from the succeeded PaymentIntent rather than from the client, and stored here rather than
   * only in `SavedPaymentMethod` because this is the card *this renter used for this booking* —
   * which is the one a deposit should be held on, not whichever card happens to be their default.
   */
  stripePaymentMethodId?: string;
  /** When Stripe confirmed the hold. Absent on an ordinary immediate charge. */
  authorizedAt?: Date;
  /** When the capture job should take the money: the rental start minus 48 hours. */
  captureDueAt?: Date;
  /** When the capture actually succeeded. */
  capturedAt?: Date;
  /**
   * The last capture failure, and how many attempts have been made.
   *
   * A failed capture is the renter's card declining 48 hours before their rental, which their §0
   * gives 24 hours to fix before the booking is cancelled with no penalty to the owner. Kept on the
   * row so a stuck capture is visible rather than silent, like `payoutError`.
   */
  captureError?: string;
  captureAttempts?: number;
  /**
   * When the renter's 24 hours to fix a declined card run out, after which the booking is cancelled
   * with no penalty to the owner (their §0).
   *
   * **Set once, on the first decline, and never moved.** Writing it on every failed attempt would
   * push the deadline forward each tick and the grace would never expire — the renter would hold an
   * owner's dates indefinitely on a card that does not work. The write requires the field to be
   * unset, which is what makes "once" true rather than intended.
   */
  captureGraceUntil?: Date;
  /** Set when a transfer was clawed back — owner cancellation after the payout had gone out. */
  transferReversedAt?: Date;
  /**
   * Money that should have come back from the owner and did not, because their balance could not
   * cover the reversal. A real debt for support to chase, not a logging detail.
   */
  reversalOutstanding?: number;

  createdAt: Date;
  updatedAt: Date;
}

/** A missing `chargeModel` means the destination charge that predates the field. */
export const chargeModelOf = (payment: { chargeModel?: ChargeModel } | null | undefined): ChargeModel =>
  payment?.chargeModel === "platform" ? "platform" : "destination";

const SavedPaymentMethodSchema = new Schema<ISavedPaymentMethod>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    type: {
      type: String,
      enum: ["apple_pay", "google_pay", "credit_card", "debit_card"],
      required: true,
    },
    label: { type: String, required: true },
    stripePaymentMethodId: { type: String },
    card: {
      last4: String,
      brand: String,
      expiryMonth: Number,
      expiryYear: Number,
    },
    isDefault: { type: Boolean, default: false },
  },
  { timestamps: true }
);

const PaymentSchema = new Schema<IPayment>(
  {
    booking: { type: Schema.Types.ObjectId, ref: "Booking", required: true },
    payer: { type: Schema.Types.ObjectId, ref: "User", required: true },
    payee: { type: Schema.Types.ObjectId, ref: "User", required: true },
    paymentMethod: { type: Schema.Types.ObjectId, ref: "SavedPaymentMethod" },
    amount: { type: Number, required: true },
    currency: { type: String, default: "CAD" },
    method: {
      type: String,
      enum: ["apple_pay", "google_pay", "credit_card", "debit_card"],
      required: true,
    },
    status: {
      type: String,
      enum: ["pending", "authorized", "completed", "failed", "refunded"],
      default: "pending",
    },
    externalReference: { type: String },
    receiptUrl: { type: String },
    refundedAt: { type: Date },
    refundReason: { type: String },
    // No default: a missing value means "nothing refunded", and a default would only apply to new
    // documents anyway (DO-NOT #13). Readers must treat absent as zero.
    refundedAmount: { type: Number },
    stripePaymentIntentId: { type: String, sparse: true, index: true },
    stripeClientSecret: { type: String },
    stripeTransferId: { type: String },
    stripeRefundId: { type: String },

    // Deliberately no schema default on chargeModel: a default would apply to new documents only
    // and would tell you nothing about the thousands that predate it. Absent means destination.
    chargeModel: { type: String, enum: ["destination", "platform"] },
    stripeChargeId: { type: String },
    payoutInitiatedAt: { type: Date, default: null },
    payoutAt: { type: Date },
    payoutError: { type: String },
    payoutAttempts: { type: Number, default: 0 },
    savedCardCharge: { type: Boolean },
    stripePaymentMethodId: { type: String },
    chargePaymentMethodId: { type: String },
    captureInitiatedAt: { type: Date, default: null },
    authorizedAt: { type: Date },
    captureDueAt: { type: Date },
    capturedAt: { type: Date },
    captureError: { type: String },
    captureAttempts: { type: Number, default: 0 },
    captureGraceUntil: { type: Date },
    transferReversedAt: { type: Date },
    reversalOutstanding: { type: Number },
  },
  { timestamps: true }
);

PaymentSchema.index({ payer: 1, createdAt: -1 });
PaymentSchema.index({ payee: 1, createdAt: -1 });
PaymentSchema.index({ booking: 1 });
// A booking can carry at most ONE completed payment. The service also checks before inserting, but
// two concurrent requests both pass that check — this is what actually prevents the double row.
// Partial, so failed/refunded attempts on the same booking stay allowed.
PaymentSchema.index(
  { booking: 1 },
  { unique: true, partialFilterExpression: { status: "completed" }, name: "one_completed_per_booking" }
);

/**
 * **One payment row per Stripe PaymentIntent.** An intent is one payment; two rows pointing at it
 * are always a bug.
 *
 * Added 2026-12-21 after exactly that happened: `findPendingByBooking` filtered on `pending`, so
 * once a row became `authorized` a repeat `create-intent` wrote a second row for the same intent.
 * Stripe's idempotency key meant both pointed at the *same* PI, so nothing looked wrong until the
 * capture job found two rows, captured once, and failed the second with "already captured" ---
 * which starts the renter's grace and ends, a day later, in a paid booking being cancelled.
 *
 * The service fix stops it being created; this stops it being possible. Sparse, because a payment
 * recorded without Stripe (the legacy client-asserted path) has no intent id and several such rows
 * must not collide on a missing field.
 */
PaymentSchema.index(
  { stripePaymentIntentId: 1 },
  {
    unique: true,
    sparse: true,
    name: "one_payment_per_intent",
  }
);
/**
 * The payout job's query: completed platform charges with no transfer yet.
 *
 * Sparse on `payoutAt` would not help — the rows it wants are precisely the ones where it is
 * absent. This indexes what the job actually filters on.
 */
PaymentSchema.index({ status: 1, chargeModel: 1, payoutAt: 1 });

/**
 * The capture job's query: authorizations that are due and not yet taken.
 *
 * Partial on `captureDueAt` existing, because that field is absent on every ordinary charge and on
 * every payment written before phase B — which is all of them. Without the partial clause this
 * index would carry every row in the collection to serve a query that wants a handful.
 */
PaymentSchema.index(
  { captureDueAt: 1, status: 1 },
  { partialFilterExpression: { captureDueAt: { $exists: true } }, name: "captures_due" }
);

SavedPaymentMethodSchema.index({ user: 1 });

export const PaymentModel = mongoose.model<IPayment>("Payment", PaymentSchema);
export const SavedPaymentMethodModel = mongoose.model<ISavedPaymentMethod>(
  "SavedPaymentMethod",
  SavedPaymentMethodSchema
);