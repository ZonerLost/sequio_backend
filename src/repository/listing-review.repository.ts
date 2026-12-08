import mongoose from "mongoose";
import {
  IListingReview,
  ListingReviewModel,
  ListingReviewReason,
  ListingReviewStatus,
} from "../models/listing-review.model";

export class ListingReviewRepository {
  /**
   * Opens a review, or returns `null` when one is already open for that item and reason.
   *
   * The duplicate is refused by the **unique partial index**, caught here as E11000 and turned into
   * a quiet `null`. That is deliberate rather than checking first: an owner editing a title repeatedly
   * fires this on every save, and a read-then-write check lets two concurrent saves both pass it —
   * the same race that let one boost credit buy two boosts. Any other write error is rethrown, so a
   * genuine failure is not swallowed as "already queued".
   */
  async open(data: {
    item: string;
    itemTitle: string;
    owner: string;
    reason: ListingReviewReason;
    evidence?: Partial<IListingReview["evidence"]>;
  }): Promise<IListingReview | null> {
    try {
      return await ListingReviewModel.create({
        item: data.item,
        itemTitle: data.itemTitle,
        owner: data.owner,
        reason: data.reason,
        status: "pending",
        evidence: {
          suggestedItemType: data.evidence?.suggestedItemType ?? null,
          confidence: data.evidence?.confidence ?? null,
          ambiguous: data.evidence?.ambiguous ?? null,
          report: data.evidence?.report ?? null,
          note: data.evidence?.note ?? null,
        },
      });
    } catch (err: any) {
      if (err?.code === 11000) return null;
      throw err;
    }
  }

  async findById(id: string): Promise<IListingReview | null> {
    if (!mongoose.Types.ObjectId.isValid(id)) return null;
    return ListingReviewModel.findById(id)
      .populate("owner", "firstName lastName email")
      .exec();
  }

  /** The queue. `status` defaults to `pending`, which is what a reviewer wants to open on. */
  async list(filter: {
    status?: ListingReviewStatus;
    reason?: ListingReviewReason;
    page?: number;
    limit?: number;
  }): Promise<{ rows: IListingReview[]; total: number }> {
    const page = Math.max(1, filter.page ?? 1);
    const limit = Math.min(100, Math.max(1, filter.limit ?? 20));
    const query: Record<string, unknown> = {};
    if (filter.status) query.status = filter.status;
    if (filter.reason) query.reason = filter.reason;

    const [rows, total] = await Promise.all([
      ListingReviewModel.find(query)
        // Oldest first: a moderation queue is worked front to back, unlike every other list here.
        .sort({ createdAt: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate("owner", "firstName lastName email")
        .exec(),
      ListingReviewModel.countDocuments(query),
    ]);
    return { rows, total };
  }

  /**
   * Records a decision, atomically, and **only** on a row that is still pending.
   *
   * `status: "pending"` is in the filter so two administrators opening the same task cannot both
   * decide it — the second gets `null` and is told somebody got there first. A read-then-save would
   * let the second overwrite the first's note and author, which is the one thing an audit row must
   * not permit.
   */
  async decide(
    id: string,
    status: Exclude<ListingReviewStatus, "pending">,
    adminId: string,
    note: string
  ): Promise<IListingReview | null> {
    if (!mongoose.Types.ObjectId.isValid(id)) return null;
    return ListingReviewModel.findOneAndUpdate(
      { _id: id, status: "pending" },
      { status, decidedBy: adminId, decidedAt: new Date(), decisionNote: note },
      { new: true }
    ).exec();
  }

  /** Counts per reason for the pending queue, so the admin screen can badge its tabs. */
  async pendingCounts(): Promise<Record<string, number>> {
    const rows = await ListingReviewModel.aggregate([
      { $match: { status: "pending" } },
      { $group: { _id: "$reason", n: { $sum: 1 } } },
    ]);
    const out: Record<string, number> = {};
    for (const r of rows) out[r._id] = r.n;
    return out;
  }

  /** Whether this item already has an open task for that reason — for tests and for the item read. */
  async pendingFor(itemId: string): Promise<IListingReview[]> {
    if (!mongoose.Types.ObjectId.isValid(itemId)) return [];
    return ListingReviewModel.find({ item: itemId, status: "pending" }).exec();
  }
}
