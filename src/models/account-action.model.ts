import mongoose, { Document, Schema } from "mongoose";

/**
 * Every enforcement decision a member of staff takes on an account — sections 7.4 and 7.5 of the
 * client's November 23–24 brief.
 *
 * > §7.4: *"If someone makes a deal outside the app, staff can close the account. Staff decide by
 * > hand, after talking with the member. **Save the date and a note of that conversation.**"*
 *
 * That last sentence is the whole reason this collection exists. Banning was a single boolean on
 * the user: no reason, no note, no author, no date. A closed account that nobody can explain is
 * indefensible if the member disputes it, and "we talked to them first" is not a claim a boolean
 * can support.
 *
 * **Append-only, like the money ledger.** An unban is a new row, never an edit of the ban. The
 * history of a decision has to survive the decision being changed — the same rule that keeps an
 * excused owner-cancellation row in place rather than deleting it.
 */
export const ACCOUNT_ACTIONS = [
  /** §7.4, and anything else that warrants closing an account. */
  "ban",
  "unban",
  /** §7.5: suspected fraud — hold the money that has not gone out yet. */
  "freeze_payouts",
  "unfreeze_payouts",
] as const;
export type AccountAction = (typeof ACCOUNT_ACTIONS)[number];

/**
 * Why. A fixed list so the admin panel can filter, with `other` carrying the explanation in the
 * note — the same shape as the owner-cancellation reasons.
 */
export const ACCOUNT_ACTION_REASONS = [
  /** §7.4 */
  "deal_outside_app",
  /** §7.5 */
  "suspected_fraud",
  "abuse_or_harassment",
  "prohibited_item",
  "identity_or_age",
  "member_request",
  "other",
] as const;
export type AccountActionReason = (typeof ACCOUNT_ACTION_REASONS)[number];

export interface IAccountAction extends Document {
  _id: mongoose.Types.ObjectId;
  user: mongoose.Types.ObjectId;
  /** The administrator who decided. Never the system: every one of these is a human judgement. */
  actor: mongoose.Types.ObjectId;
  action: AccountAction;
  reason: AccountActionReason;
  /**
   * The note §7.4 asks for — what was discussed with the member, and when.
   *
   * Required on every action including an unban: reversing a decision needs a reason on the
   * record just as much as taking one did.
   */
  note: string;
  createdAt: Date;
}

const AccountActionSchema = new Schema<IAccountAction>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    actor: { type: Schema.Types.ObjectId, ref: "User", required: true },
    action: { type: String, enum: ACCOUNT_ACTIONS, required: true },
    reason: { type: String, enum: ACCOUNT_ACTION_REASONS, required: true },
    note: { type: String, required: true, trim: true, minlength: 10, maxlength: 2000 },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

/** The account's own history, newest first — what an administrator opens before deciding again. */
AccountActionSchema.index({ user: 1, createdAt: -1 });
/** The platform-wide log, filterable by what was done. */
AccountActionSchema.index({ action: 1, createdAt: -1 });

export const AccountActionModel = mongoose.model<IAccountAction>(
  "AccountAction",
  AccountActionSchema
);
