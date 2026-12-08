/**
 * Reporting a listing, a message or a review — section 7.6 of the client's November brief.
 *
 * Before this there was exactly one report button, on a profile. Their brief asks for four, and
 * explicitly as a backstop to the text filter: *"people will find ways around the filter"*. A
 * filter that cannot be appealed to a human is a filter people route around in silence.
 *
 * **One model, four targets.** Every report still names a person in `reportedUser` — a listing has
 * an owner, a message a sender, a review an author — so the administrator queue, the existing
 * indexes and the 30-odd rows written before this all keep working. `target` says *what* was
 * reported, and its absence means the profile, which is what every older row is.
 */
import mongoose from "mongoose";

import { AppError } from "../middleware/error.middleware";
import { HTTP_STATUS } from "../config/constants";
import { getId } from "../helpers/id.helper";
import { listingReviewService } from "./listing-review.service";
import { ItemModel } from "../models/item.model";
import { MessageModel } from "../models/chat.model";
import { ReviewModel } from "../models/review.model";
import { UserModel } from "../models/user.model";
import {
  REPORT_REASONS,
  ReportReason,
  ReportTargetKind,
  UserReportModel,
} from "../models/user-report.model";

export interface ReportInput {
  reason: ReportReason;
  description?: string;
  conversationId?: string;
}

/**
 * Who a reportable thing belongs to.
 *
 * Returning the owner rather than just validating the id is what lets one administrator screen
 * answer "how many reports does this member have against them" across all four kinds.
 */
const ownerOfTarget = async (
  kind: ReportTargetKind,
  id: string
): Promise<{ ownerId: string; conversationId?: string }> => {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new AppError("Invalid ID format", HTTP_STATUS.BAD_REQUEST);
  }

  switch (kind) {
    case "user": {
      const user = await UserModel.findById(id).select("_id").lean();
      if (!user) throw new AppError("User not found", HTTP_STATUS.NOT_FOUND);
      return { ownerId: id };
    }
    case "listing": {
      const item = await ItemModel.findById(id).select("owner").lean();
      if (!item) throw new AppError("Item not found", HTTP_STATUS.NOT_FOUND);
      return { ownerId: getId((item as { owner: unknown }).owner) };
    }
    case "message": {
      const message = await MessageModel.findById(id).select("sender conversation").lean();
      if (!message) throw new AppError("Message not found", HTTP_STATUS.NOT_FOUND);
      const m = message as { sender: unknown; conversation: unknown };
      // The conversation rides along so an administrator can open the thread the message sits in
      // rather than hunting for it — the same reason the profile report already took one.
      return { ownerId: getId(m.sender), conversationId: getId(m.conversation) };
    }
    case "review": {
      const review = await ReviewModel.findById(id).select("reviewer").lean();
      if (!review) throw new AppError("Review not found", HTTP_STATUS.NOT_FOUND);
      return { ownerId: getId((review as { reviewer: unknown }).reviewer) };
    }
  }
};

export class ReportService {
  /**
   * Files a report against any of the four kinds of thing.
   *
   * - **You cannot report your own.** Checked against the resolved owner, so reporting your own
   *   listing is refused as surely as reporting your own profile.
   * - **One report per reporter per target.** A second attempt is a 409 rather than a silent
   *   duplicate, which is the existing behaviour for profiles, extended. Reporting two different
   *   messages from the same person is two reports, deliberately: they are two pieces of evidence.
   * - **The reason is validated against the list**, not merely typed, because Joi's `valid()` on
   *   the route and this check protect different entry points.
   */
  async report(
    reporterId: string,
    kind: ReportTargetKind,
    targetId: string,
    data: ReportInput
  ) {
    if (!REPORT_REASONS.includes(data.reason)) {
      throw new AppError(
        `Invalid reason. Must be one of: ${REPORT_REASONS.join(", ")}`,
        HTTP_STATUS.BAD_REQUEST
      );
    }

    const { ownerId, conversationId } = await ownerOfTarget(kind, targetId);

    if (ownerId === reporterId) {
      const what =
        kind === "user" ? "yourself" : kind === "listing" ? "your own listing" : `your own ${kind}`;
      throw new AppError(`Cannot report ${what}`, HTTP_STATUS.BAD_REQUEST);
    }

    const duplicate = await UserReportModel.findOne(
      kind === "user"
        ? // Older profile reports carry no target, so the duplicate check has to look for both
          // shapes or someone who reported a profile last month can report it again today.
          {
            reportedBy: reporterId,
            reportedUser: targetId,
            $or: [{ target: { $exists: false } }, { "target.kind": "user" }],
          }
        : { reportedBy: reporterId, "target.kind": kind, "target.id": targetId }
    ).lean();

    if (duplicate) {
      throw new AppError(
        `You have already submitted a report against this ${kind === "user" ? "user" : kind}`,
        HTTP_STATUS.CONFLICT
      );
    }

    const report = await UserReportModel.create({
      reportedBy: reporterId,
      reportedUser: ownerId,
      target: { kind, id: targetId },
      reason: data.reason,
      description: data.description,
      conversationId: data.conversationId ?? conversationId,
    });

    /**
     * A reported **listing** becomes a moderation task, so the report reaches the screen where a
     * listing can actually be taken down rather than only the per-member report list.
     *
     * The client's own argument for the report buttons is that "people will find ways around the
     * filter" — a report that cannot be acted on is the thing people route around in silence. Only
     * `listing` is routed: a reported message, review or profile is about a person, and that is the
     * account-action queue's business, not this one.
     *
     * Guarded and not awaited: the report is already filed, and a reporter must not see an error
     * for an operation that succeeded (DO-NOT #8).
     */
    if (kind === "listing") {
      void listingReviewService
        .enqueueReported(targetId, String(report._id))
        .catch(() => {});
    }

    return report;
  }
}

export const reportService = new ReportService();
