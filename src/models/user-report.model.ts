import mongoose, { Schema, Document } from "mongoose";

export const REPORT_REASONS = [
  "spam",
  "fake_profile",
  "harassment",
  "inappropriate_content",
  "scam",
  "other",
] as const;

export type ReportReason = (typeof REPORT_REASONS)[number];
export type ReportStatus = "pending" | "reviewed" | "dismissed";

/**
 * What was reported — section 7.6 of the client's November brief asks for a report button on
 * listings, profiles, messages **and** reviews, where before there was only one on a profile.
 *
 * Added beside `reportedUser` rather than replacing it. `reportedUser` keeps meaning *the person
 * this report is about*, which is always resolvable — a listing has an owner, a message a sender,
 * a review an author — so every administrator screen and every index that filters on it keeps
 * working, and the 30-odd existing rows need no migration.
 *
 * **A missing `target` means the profile itself**, which is what every report before this was
 * (DO-NOT #13: absent is not a value, so never filter on `{ "target.kind": "user" }`). Read it
 * through `targetOf()`.
 */
export const REPORT_TARGET_KINDS = ["user", "listing", "message", "review"] as const;
export type ReportTargetKind = (typeof REPORT_TARGET_KINDS)[number];

export interface IUserReport extends Document {
  _id: mongoose.Types.ObjectId;
  reportedBy: mongoose.Types.ObjectId;
  reportedUser: mongoose.Types.ObjectId;
  target?: { kind: ReportTargetKind; id: mongoose.Types.ObjectId };
  reason: ReportReason;
  description?: string;
  conversationId?: mongoose.Types.ObjectId;
  status: ReportStatus;
  createdAt: Date;
  updatedAt: Date;
}

/** The target of a report, reading a row written before targets existed as a profile report. */
export const targetOf = (
  report: Pick<IUserReport, "target" | "reportedUser">
): { kind: ReportTargetKind; id: mongoose.Types.ObjectId } =>
  report.target ?? { kind: "user", id: report.reportedUser };

const UserReportSchema = new Schema<IUserReport>(
  {
    reportedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    reportedUser: { type: Schema.Types.ObjectId, ref: "User", required: true },
    target: {
      kind: { type: String, enum: REPORT_TARGET_KINDS },
      id: { type: Schema.Types.ObjectId },
    },
    reason: { type: String, enum: REPORT_REASONS, required: true },
    description: { type: String, trim: true, maxlength: 500 },
    conversationId: { type: Schema.Types.ObjectId, ref: "Conversation" },
    status: {
      type: String,
      enum: ["pending", "reviewed", "dismissed"],
      default: "pending",
    },
  },
  { timestamps: true }
);

UserReportSchema.index({ reportedBy: 1, reportedUser: 1 });
UserReportSchema.index({ reportedUser: 1, status: 1 });
// "has this person already reported this thing" — the duplicate check, which is now per target
// rather than per user. Sparse, because every row written before targets existed has none.
UserReportSchema.index({ reportedBy: 1, "target.kind": 1, "target.id": 1 }, { sparse: true });
// The administrator queue, newest first, filtered by what kind of thing was reported.
UserReportSchema.index({ status: 1, "target.kind": 1, createdAt: -1 });

export const UserReportModel = mongoose.model<IUserReport>(
  "UserReport",
  UserReportSchema
);
