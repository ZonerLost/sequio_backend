import { AppError } from "../middleware/error.middleware";
import { HTTP_STATUS } from "../config/constants";
import {
  IListingReview,
  ListingReviewReason,
  ListingReviewStatus,
  LISTING_REVIEW_REASONS,
} from "../models/listing-review.model";
import { ListingReviewRepository } from "../repository/listing-review.repository";
import { ItemRepository } from "../repository/item.repository";
import { Placement, placeInTaxonomy } from "../helpers/catalog-mapping.helper";
import { ItemTypeModel } from "../models/catalog.model";
import { IItem } from "../types";

const repo = new ListingReviewRepository();
const itemRepo = new ItemRepository();

const idOf = (v: unknown): string => {
  if (!v) return "";
  const o = v as { _id?: unknown };
  return o._id ? String(o._id) : String(v);
};

/**
 * The listing moderation queue. See `listing-review.model.ts` for why it exists and the four rules
 * it gets its authority from.
 *
 * Everything that *opens* a task is deliberately fire-and-forget: the caller is an owner publishing
 * a listing or a member filing a report, and neither operation may fail because a moderation row
 * would not write. The `enqueue*` methods therefore never throw, and the call sites still add
 * `.catch(() => {})` because a swallowed promise rejection is what `server.ts` turns into
 * `process.exit(1)`.
 */
export class ListingReviewService {
  /**
   * Decides from a `Placement` whether a freshly saved listing needs a human, and opens the task.
   *
   * Reads the placement the service already computed rather than classifying again — a second
   * `classify()` call would be a second answer, and the two could disagree.
   *
   * - **`possible_prohibited`** when the classifier pointed at a `prohibited` or `under_review`
   *   type and the listing was published anyway. That combination means it was ambiguous or below
   *   `ENFORCEMENT_CONFIDENCE`, which is exactly the case the code comments say must not be refused
   *   automatically and must not be ignored either.
   * - **`unplaced`** when no category could be derived at all. Not a judgement, just filing.
   *
   * Checked in that order, because a suspicious listing is a more urgent question than an unfiled
   * one and a listing can be both.
   */
  async enqueueFromPlacement(item: IItem, placement: Placement): Promise<void> {
    try {
      const itemId = idOf((item as unknown as { _id: unknown })._id);
      const ownerId = idOf(item.owner);
      if (!itemId || !ownerId) return;

      const s = placement.suggestion;
      if (s && (s.eligibility === "prohibited" || s.eligibility === "under_review")) {
        await repo.open({
          item: itemId,
          itemTitle: item.title ?? "",
          owner: ownerId,
          reason: "possible_prohibited",
          evidence: {
            suggestedItemType: s.itemType,
            confidence: s.confidence,
            // `Placement` does not carry the classifier's own ambiguity flag, and it is not
            // re-derived here: being published while pointing at a prohibited type already means it
            // was ambiguous or under the threshold. Recording a guess would be worse than null.
            ambiguous: null,
            note:
              `The classifier matched "${s.itemTypeName}" (${s.eligibility}) at ` +
              `${s.confidence.toFixed(2)}, below the threshold that refuses a listing outright. ` +
              `Published, and flagged for a human.`,
          },
        });
        return;
      }

      if (!placement.taxonomy.category) {
        await repo.open({
          item: itemId,
          itemTitle: item.title ?? "",
          owner: ownerId,
          reason: "unplaced",
          evidence: {
            note:
              "Neither the owner's choice, the legacy map nor the classifier could place this " +
              "listing. It needs filing by hand.",
          },
        });
      }
    } catch {
      // Never fails the owner's request. See the class comment.
    }
  }

  /** §7.6 — a reported listing becomes a moderation task. Never fails the reporter's request. */
  async enqueueReported(itemId: string, reportId: string): Promise<void> {
    try {
      const item = await itemRepo.findById(itemId);
      if (!item) return;
      await repo.open({
        item: itemId,
        itemTitle: item.title ?? "",
        owner: idOf(item.owner),
        reason: "reported",
        evidence: { report: reportId as never, note: "Reported by a member." },
      });
    } catch {
      /* see the class comment */
    }
  }

  /**
   * An administrator queues a listing by hand.
   *
   * This is the override path for the gap no rule closes: the client's alias table contains no
   * words for the three prohibited types, so a listing titled "Blue car" matches nothing and
   * reaches nobody. CLAUDE.md is explicit that broadening the aliases is the wrong fix — "car"
   * would refuse car jacks, roof boxes and car vacuums. A human putting it in the queue is the fix.
   *
   * Unlike the `enqueue*` methods this one **does** throw: an administrator who asked for something
   * is entitled to be told it did not happen.
   */
  async queueManually(itemId: string, note: string): Promise<IListingReview> {
    const item = await itemRepo.findById(itemId);
    if (!item) throw new AppError("Listing not found", HTTP_STATUS.NOT_FOUND);

    const row = await repo.open({
      item: itemId,
      itemTitle: item.title ?? "",
      owner: idOf(item.owner),
      reason: "manual",
      evidence: { note },
    });
    if (!row) {
      throw new AppError(
        "This listing already has an open review for that reason.",
        HTTP_STATUS.CONFLICT
      );
    }
    return row;
  }

  async list(filter: {
    status?: ListingReviewStatus;
    reason?: ListingReviewReason;
    page?: number;
    limit?: number;
  }) {
    // Default to the open queue. A reviewer opening the screen wants work, not history.
    const status = filter.status ?? "pending";
    const [{ rows, total }, counts] = await Promise.all([
      repo.list({ ...filter, status }),
      repo.pendingCounts(),
    ]);
    return {
      rows,
      total,
      pendingCounts: counts,
      reasons: LISTING_REVIEW_REASONS,
    };
  }

  /**
   * Records a decision and carries it out.
   *
   * Three outcomes, and the order of operations is what matters in each:
   *
   * - **approve** — nothing happens to the listing. The row closes so it stops appearing.
   * - **refile** — only from `unplaced`, and the placement runs through `placeInTaxonomy` so a
   *   moderator cannot write a taxonomy the owner's own path would have refused. If the chosen type
   *   turns out to be prohibited, the refile is **refused with a pointer to `remove`** rather than
   *   quietly filing a listing that may not exist: those are different decisions and a reviewer who
   *   meant one should not get the other.
   * - **remove** — `isActive: false`, never a delete. Bookings, reviews, chats and the eco ledger
   *   all reference items by id.
   *
   * **The row is claimed before the work is done.** `decide` only matches a row that is still
   * pending, so two administrators opening the same task cannot both act on it. If the work then
   * fails, the row is left decided and the failure is reported — the reverse, doing the work first,
   * would let a retry take the listing down twice and overwrite the first reviewer's note.
   */
  async decide(
    id: string,
    input: {
      action: "approve" | "refile" | "remove";
      note: string;
      adminId: string;
      itemType?: string;
    }
  ) {
    const existing = await repo.findById(id);
    if (!existing) throw new AppError("Review not found", HTTP_STATUS.NOT_FOUND);
    if (existing.status !== "pending") {
      throw new AppError(
        `This review was already closed as "${existing.status}". Open a new one rather than ` +
          `rewriting a decision somebody has already made.`,
        HTTP_STATUS.CONFLICT
      );
    }

    // Resolve the placement BEFORE claiming the row, so a bad item type does not burn the task.
    let placement: Placement | null = null;
    if (input.action === "refile") {
      if (!input.itemType) {
        throw new AppError(
          "itemType is required to refile a listing. Pick one from GET /items/catalog.",
          HTTP_STATUS.BAD_REQUEST
        );
      }
      /**
       * A slug that does not exist and a slug that is prohibited are **different answers** and get
       * different codes. `placeInTaxonomy` returns `allowed: false` for both, so lumping them
       * together produced "Unknown item type "x". Pick one from GET /items/catalog. Use action
       * remove if this listing should come down." — two unrelated instructions in one sentence, for
       * what is usually a typo.
       */
      const type = await ItemTypeModel.findOne({
        slug: input.itemType,
        active: true,
        mergedInto: null,
      }).lean();
      if (!type) {
        throw new AppError(
          `Unknown item type "${input.itemType}". Pick one from GET /items/catalog.`,
          HTTP_STATUS.UNPROCESSABLE
        );
      }

      placement = await placeInTaxonomy({ itemType: input.itemType });
      if (!placement.allowed) {
        // Reachable only for a prohibited or under-review type now, so the pointer to `remove`
        // is always the right advice when it fires.
        throw new AppError(
          `${placement.reason} Use action "remove" if this listing should come down.`,
          HTTP_STATUS.UNPROCESSABLE
        );
      }
    }

    const status: Exclude<ListingReviewStatus, "pending"> =
      input.action === "approve" ? "approved" : input.action === "refile" ? "refiled" : "removed";

    const row = await repo.decide(id, status, input.adminId, input.note);
    if (!row) {
      throw new AppError(
        "Another administrator decided this review first.",
        HTTP_STATUS.CONFLICT
      );
    }

    let item = null;
    if (input.action === "refile" && placement) {
      // Dot paths, never the nested object: assigning `taxonomy` would replace the subdocument
      // (DO-NOT #3). `source: "admin"` because a moderator filed it, not the owner.
      item = await itemRepo.updateById(idOf(row.item), {
        "taxonomy.category": placement.taxonomy.category,
        "taxonomy.subcategory": placement.taxonomy.subcategory,
        "taxonomy.itemType": placement.taxonomy.itemType,
        "taxonomy.source": "admin",
        "taxonomy.classifiedAt": new Date(),
      } as never);
    }
    if (input.action === "remove") {
      item = await itemRepo.updateById(idOf(row.item), { isActive: false } as never);
    }

    return { review: row, item };
  }

  /** The reasons and statuses, so the admin screen does not hardcode them. */
  reasons() {
    return LISTING_REVIEW_REASONS;
  }
}

export const listingReviewService = new ListingReviewService();
