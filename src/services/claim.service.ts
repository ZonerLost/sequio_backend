import mongoose from "mongoose";
import {
  DisputeModel,
  ClaimStage,
  DisputeReason,
  REASONS_BY_STAGE,
  PAYOUT_FREEZING_STAGES,
} from "../models/dispute.model";
import { BookingModel } from "../models/booking.model";
import { ItemModel } from "../models/item.model";
import { AppError } from "../middleware/error.middleware";
import { HTTP_STATUS } from "../config/constants";
import { getId } from "../helpers/id.helper";
import { claimRemedyFor } from "../helpers/cancellation.helper";
import { rentalStartsAt } from "../helpers/cancellation.helper";
import { depositFor } from "../helpers/deposit.helper";
import { depositService } from "./deposit.service";
import { notifyClaimOpened, notifyClaimResponse, notifyClaimDecided } from "../helpers/notification.triggers";
import { recordMoneyEvent } from "../helpers/money-event.helper";
import { logger } from "../config/logger";
import { signUrls } from "../helpers/s3.helper";
import { EVIDENCE_URL_TTL_SECONDS } from "./dispute.service";

/**
 * Section 4 — problems and claims.
 *
 * **An extension of Disputes, not a second system**, which the client confirmed on 9 December. That
 * answer bought more than a saved table: `release-deposit-holds` already refuses to release a hold
 * while a dispute is open, so a claim inherits the one interlock that actually protects the money.
 * A separate claims table would have needed that written again, and forgetting it would release the
 * deposit out from under the claim.
 *
 * ## Nothing here refunds on the claimant's word
 *
 * Their rule for "not handed over" is unconditional — *"100% back"* — and it is still not automatic.
 * A claim is one party's unverified account: a renter who used the item for three days and then says
 * it was never handed over would be paid in full by a rule that trusts its input. Their own brief
 * says *"Atussa checks the proof"*, and this codebase has already made that call once — section
 * 7.3's renter half was deliberately left for this phase rather than refund on an unchecked claim.
 *
 * So opening a claim moves no money. It computes what the remedy probably is, explains the
 * reasoning in a sentence, and puts both in front of an administrator. `decide()` is the only thing
 * here that touches a balance.
 *
 * ## The three moments are three different remedies
 *
 * | Stage | What is argued | Where the money comes from |
 * |---|---|---|
 * | `at_pickup` | the rental never started | the rental payment, in full |
 * | `during_rental` | it failed part way | the rental payment, pro-rata on unused days |
 * | `after_return` | damage | the **deposit hold**, never the rental payment |
 *
 * `claimStage` is stored rather than derived from the reason and the booking's status, because a
 * derivation like that is correct until a status moves under it — and these statuses move on a
 * scheduler tick.
 */

/**
 * How long after a handover a pickup claim may be raised. **24 hours.**
 *
 * Their section 4.1 says "at pickup" without a number. A renter standing at the door needs no
 * window at all, but one who gets the item home and finds it is not what was advertised is making
 * the same complaint a few hours later, and refusing them would push the argument to support. A day
 * is long enough for that and short enough that it cannot become a mid-rental complaint wearing a
 * pickup remedy — which matters, because the pickup remedy is 100%.
 */
export const AT_PICKUP_WINDOW_HOURS = 24;

/**
 * How long after the return an owner may claim damage. **24 hours**, which is the client's own
 * figure and the same window the inspection reminders count against — deliberately the same number
 * from the same instant, so an owner nudged at 22 hours still has two hours to act on the nudge.
 */
export const AFTER_RETURN_WINDOW_HOURS = 24;

/**
 * How long the other party has to answer. **48 hours**, raised from 24 by the client's own
 * revision of section 4.3.
 */
export const RESPONSE_WINDOW_HOURS = 48;

const HOUR_MS = 3_600_000;

/** Statuses in which a claim may be raised at all. */
const CLAIMABLE_STATUSES = [
  "accepted",
  "ready_for_handover",
  "active",
  "awaiting_return",
  "returned_awaiting_inspection",
  "completed",
];

export class ClaimService {
  /**
   * Open a claim.
   *
   * Who may raise what is fixed by the stage: the **renter** argues about getting the item (`4.1`,
   * `4.2`), the **owner** argues about getting it back (`4.3`). Letting either side raise either
   * would mean an owner could file a "not handed over" claim against themselves, which is not a
   * thing, and a renter could claim damage against their own deposit.
   */
  async open(
    bookingId: string,
    userId: string,
    data: {
      stage: ClaimStage;
      reason: DisputeReason;
      description: string;
      amountClaimedCents?: number;
    }
  ) {
    const booking = await BookingModel.findById(bookingId)
      .select(
        "renter owner item status startDate endDate totalDays pickupTimeFrom handover returned pricing depositHold paymentStatus"
      )
      .lean();
    if (!booking) throw new AppError("Booking not found", HTTP_STATUS.NOT_FOUND);

    const renterId = getId(booking.renter);
    const ownerId = getId(booking.owner);
    if (userId !== renterId && userId !== ownerId) {
      throw new AppError("Access denied", HTTP_STATUS.FORBIDDEN);
    }

    if (!CLAIMABLE_STATUSES.includes(booking.status)) {
      throw new AppError(
        `A claim cannot be raised on a booking that is "${booking.status}".`,
        HTTP_STATUS.BAD_REQUEST
      );
    }

    const allowed = REASONS_BY_STAGE[data.stage];
    if (!allowed?.includes(data.reason)) {
      throw new AppError(
        `"${data.reason}" is not a reason that can be raised ${data.stage.replace(/_/g, " ")}. ` +
          `Use one of: ${allowed?.join(", ") ?? "none"}.`,
        HTTP_STATUS.BAD_REQUEST
      );
    }

    const isRenterStage = data.stage === "at_pickup" || data.stage === "during_rental";
    if (isRenterStage && userId !== renterId) {
      throw new AppError(
        "Only the renter can raise this. An owner with a problem about the return claims after it.",
        HTTP_STATUS.FORBIDDEN
      );
    }
    if (data.stage === "after_return" && userId !== ownerId) {
      throw new AppError(
        "Only the owner can claim after the return.",
        HTTP_STATUS.FORBIDDEN
      );
    }

    const item = await ItemModel.findById(booking.item)
      .select("title location depositAmount")
      .lean();

    await this.assertInWindow(data.stage, booking, item);

    /**
     * The amount is the owner's ask on a damage claim, **capped by the hold**. Asking above it is
     * refused with the cap named rather than silently reduced, the same choice the refund-request
     * cap makes: an owner who asked for $400 and saw a $200 claim would read the difference as
     * Atussa taking a cut.
     */
    let amountClaimedCents: number | undefined;
    if (data.stage === "after_return") {
      const deposit = depositFor(
        booking as never,
        (item?.depositAmount as number | undefined) ?? null,
        (item?.location as never) ?? null
      );
      const held =
        booking.depositHold?.status === "authorized"
          ? (booking.depositHold.amountCents ?? 0)
          : deposit.holdCents;
      if (!data.amountClaimedCents || data.amountClaimedCents <= 0) {
        throw new AppError(
          "Say how much you are claiming.",
          HTTP_STATUS.BAD_REQUEST
        );
      }
      if (held <= 0) {
        throw new AppError(
          "There is no deposit on this rental, so there is nothing to claim against. Raise an " +
            "ordinary dispute instead.",
          HTTP_STATUS.BAD_REQUEST
        );
      }
      if (data.amountClaimedCents > held) {
        throw new AppError(
          `You can claim at most ${(held / 100).toFixed(2)} — that is the whole deposit held ` +
            `for this rental.`,
          HTTP_STATUS.BAD_REQUEST
        );
      }
      amountClaimedCents = data.amountClaimedCents;
    }

    const against = userId === renterId ? booking.owner : booking.renter;
    const respondBy = new Date(Date.now() + RESPONSE_WINDOW_HOURS * HOUR_MS);

    let claim;
    try {
      claim = await DisputeModel.create({
        booking: new mongoose.Types.ObjectId(bookingId),
        reportedBy: new mongoose.Types.ObjectId(userId),
        reportedAgainst: new mongoose.Types.ObjectId(getId(against)),
        reason: data.reason,
        description: data.description,
        status: "open",
        claimStage: data.stage,
        ...(amountClaimedCents === undefined ? {} : { amountClaimedCents }),
        respondBy,
      });
    } catch (err: unknown) {
      /**
       * One claim per booking per reporter **per stage**, enforced by the unique partial index
       * rather than a preceding read — the same race that let one boost credit buy two boosts.
       *
       * Per *stage*, deliberately. The existing dispute rule is one per booking per reporter
       * forever, which is right for a dispute and wrong here: a renter whose pickup complaint was
       * settled must still be able to claim when the item breaks three days later. Those are two
       * different events about two different things.
       */
      if ((err as { code?: number }).code === 11000) {
        throw new AppError(
          "You have already raised a claim for this stage of this rental.",
          HTTP_STATUS.CONFLICT
        );
      }
      throw err;
    }

    notifyClaimOpened(
      getId(against),
      item?.title ?? "your rental",
      data.stage,
      respondBy,
      String(claim._id)
    ).catch(() => {});

    if (PAYOUT_FREEZING_STAGES.includes(data.stage)) {
      logger.info(
        `[claims] ${data.stage} claim ${String(claim._id)} opened — booking ${bookingId} payout frozen`
      );
    }

    return this.withRemedy(
      claim.toObject() as unknown as Record<string, unknown>,
      booking as never,
      item
    );
  }

  /**
   * The other party answers. One reply, not a thread.
   *
   * **Late is accepted, and recorded as late.** Their rule gives 48 hours and says Atussa decides
   * after that; it does not say a late answer is thrown away. Refusing it would mean an
   * administrator ruling on a case while the reply sits rejected in somebody's outbox, which is a
   * worse outcome than a decision that reads "they answered eight hours late". `respondBy` is on
   * the record, so lateness is visible without being fatal.
   */
  async respond(claimId: string, userId: string, text: string) {
    const claim = await DisputeModel.findById(claimId).lean();
    if (!claim) throw new AppError("Claim not found", HTTP_STATUS.NOT_FOUND);
    if (!claim.claimStage) {
      throw new AppError(
        "This is an ordinary dispute, not a claim. Add evidence to it instead.",
        HTTP_STATUS.BAD_REQUEST
      );
    }
    if (String(claim.reportedAgainst) !== userId) {
      throw new AppError(
        "Only the party a claim is against can answer it.",
        HTTP_STATUS.FORBIDDEN
      );
    }
    if (!["open", "under_review"].includes(claim.status)) {
      throw new AppError(
        `This claim is "${claim.status}" and is no longer open to a reply.`,
        HTTP_STATUS.CONFLICT
      );
    }

    // Claimed atomically, so two taps leave one reply rather than overwriting each other.
    const answered = await DisputeModel.findOneAndUpdate(
      { _id: claimId, "response.at": null, status: { $in: ["open", "under_review"] } },
      {
        $set: {
          response: {
            text: text.trim(),
            at: new Date(),
            by: new mongoose.Types.ObjectId(userId),
          },
          status: "under_review",
        },
      },
      { new: true }
    ).lean();
    if (!answered) {
      throw new AppError("You have already answered this claim.", HTTP_STATUS.CONFLICT);
    }

    const late = claim.respondBy ? Date.now() > new Date(claim.respondBy).getTime() : false;
    if (late) {
      logger.info(`[claims] claim ${claimId} answered after its deadline`);
    }

    notifyClaimResponse(String(claim.reportedBy), String(claim.booking), String(claim._id)).catch(
      () => {}
    );

    return { ...answered, respondedLate: late };
  }

  /**
   * An administrator rules, and this is the only thing in section 4 that moves money.
   *
   * Two pots, and they are not interchangeable:
   *
   * - **`refundCents`** comes out of the rental payment. Pickup and mid-rental claims settle here.
   * - **`depositCapturedCents`** comes out of the deposit hold. Damage claims settle here, through
   *   `depositService.settle`, which is already the one place a hold is captured and already caps
   *   at what is held.
   *
   * A decision is recorded **before** either is attempted and stays recorded if the money fails,
   * the same rule the refund requests follow: an administrator who ruled has ruled, and a bank
   * error must not silently un-decide it. `outcome.settlementError` is where support looks.
   */
  async decide(
    claimId: string,
    adminId: string,
    data: {
      refundCents?: number;
      depositCapturedCents?: number;
      inFavourOf: "renter" | "owner" | "split";
      note: string;
    }
  ) {
    const claim = await DisputeModel.findById(claimId).lean();
    if (!claim) throw new AppError("Claim not found", HTTP_STATUS.NOT_FOUND);
    if (!claim.claimStage) {
      throw new AppError(
        "This is an ordinary dispute. Resolve it through the dispute routes.",
        HTTP_STATUS.BAD_REQUEST
      );
    }
    if (claim.outcome?.decidedAt) {
      throw new AppError("This claim has already been decided.", HTTP_STATUS.CONFLICT);
    }
    if (!data.note?.trim()) {
      throw new AppError(
        "Record why. This decision moves somebody's money and has to be defensible later.",
        HTTP_STATUS.BAD_REQUEST
      );
    }

    const refundCents = Math.max(0, Math.round(data.refundCents ?? 0));
    const depositCents = Math.max(0, Math.round(data.depositCapturedCents ?? 0));

    /**
     * A deposit capture on a pickup or mid-rental claim is refused rather than quietly ignored.
     * Those stages argue about the rental, the deposit secures the item, and an administrator
     * reaching for the wrong pot should be told so — not have the figure dropped and wonder later
     * why the owner was never paid.
     */
    if (depositCents > 0 && claim.claimStage !== "after_return") {
      throw new AppError(
        `A ${claim.claimStage.replace(/_/g, " ")} claim is settled from the rental payment, not ` +
          "the deposit. The deposit secures the item's condition.",
        HTTP_STATUS.BAD_REQUEST
      );
    }
    if (refundCents > 0 && claim.claimStage === "after_return") {
      throw new AppError(
        "A claim after the return is settled from the deposit, not by refunding the rental — the " +
          "rental happened.",
        HTTP_STATUS.BAD_REQUEST
      );
    }

    // Claim the decision atomically, so two administrators cannot both rule.
    const decided = await DisputeModel.findOneAndUpdate(
      { _id: claimId, "outcome.decidedAt": null },
      {
        $set: {
          "outcome.refundCents": refundCents,
          "outcome.depositCapturedCents": depositCents,
          "outcome.inFavourOf": data.inFavourOf,
          "outcome.note": data.note.trim(),
          "outcome.decidedBy": new mongoose.Types.ObjectId(adminId),
          "outcome.decidedAt": new Date(),
          status:
            data.inFavourOf === "renter"
              ? "resolved_for_renter"
              : data.inFavourOf === "owner"
                ? "resolved_for_owner"
                : "resolved_mutually",
          resolvedBy: new mongoose.Types.ObjectId(adminId),
          resolvedAt: new Date(),
        },
      },
      { new: true }
    ).lean();
    if (!decided) {
      throw new AppError("This claim was decided a moment ago.", HTTP_STATUS.CONFLICT);
    }

    let settlementError: string | undefined;

    if (depositCents > 0) {
      try {
        const settled = await depositService.settle(
          String(claim.booking),
          depositCents,
          `claim ${claimId}: ${data.note.trim().slice(0, 120)}`,
          { kind: "admin", id: adminId }
        );
        if (!settled.captured && depositCents > 0) {
          settlementError = "the deposit hold could not be captured";
        }
      } catch (err: unknown) {
        settlementError = `deposit capture failed: ${String(
          (err as { message?: string })?.message ?? err
        )}`;
      }
    }

    if (refundCents > 0) {
      /**
       * The rental refund is **recorded as owed and left for the existing refund path**, not issued
       * here. `PUT /admin/payments/:id/refund` already refunds, already records who did it, and
       * already keeps `refundedAmount` in step with the unique payment index — a second refund call
       * site would be a second place for those three to drift, and the cancellation notes record
       * what that drift cost last time.
       */
      recordMoneyEvent({
        type: "adjustment",
        bookingId: String(claim.booking),
        amountCents: refundCents,
        /**
         * `none`, because nothing has moved yet. A row claiming money left the balance when it has
         * not is worse than no row: `bookingNetCents()` filters on this field for exactly that
         * reason, and an owed-but-unpaid refund counted as revenue would misstate every total.
         */
        balanceEffect: "none",
        reason: `claim ${claimId} ruled: ${refundCents} cents owed to the renter`,
        actor: { kind: "admin", id: adminId },
        idempotencyKey: `claim-refund-owed-${claimId}`,
      }).catch(() => {});
    }

    if (settlementError) {
      await DisputeModel.updateOne(
        { _id: claimId },
        { $set: { "outcome.settlementError": settlementError } }
      );
      logger.error(`[claims] claim ${claimId} decided but not settled: ${settlementError}`);
    }

    const item = await ItemModel.findById(
      (await BookingModel.findById(claim.booking).select("item").lean())?.item
    )
      .select("title")
      .lean();

    for (const party of [String(claim.reportedBy), String(claim.reportedAgainst)]) {
      notifyClaimDecided(
        party,
        item?.title ?? "your rental",
        data.inFavourOf,
        String(claim._id)
      ).catch(() => {});
    }

    return { ...decided, settlementError: settlementError ?? null };
  }

  /** Both sides see their own, like `GET /disputes/my`. */
  async listMine(userId: string) {
    const rows = await DisputeModel.find({
      claimStage: { $exists: true },
      $or: [{ reportedBy: userId }, { reportedAgainst: userId }],
    })
      .sort({ createdAt: -1 })
      .lean();
    return rows.map((r) => ({
      ...r,
      myRole: String(r.reportedBy) === userId ? "claimant" : "responding",
      responseOverdue:
        !r.response?.at && r.respondBy ? Date.now() > new Date(r.respondBy).getTime() : false,
    }));
  }

  /**
   * The administrator's queue. `responseOverdue` is computed rather than stored, because it is a
   * fact about now rather than about the claim — a stored flag would need a job to flip it and
   * would be wrong for the minutes between the deadline and the tick.
   */
  /**
   * The administrator's queue.
   *
   * **Every row carries `suggestedRemedy`, and that is the point of the screen.** `withRemedy`
   * exists precisely so "the admin screen and the claimant see the same reasoning" — its own comment
   * — but until 2026-12-28 it was called from `open()` alone, the claimant's view. The admin paths
   * never computed it, because neither loads the booking, so whoever had to decide a claim saw a
   * number box and no guidance. A figure with no reasoning beside it is one somebody will either
   * rubber-stamp or distrust, and both are failures.
   *
   * **The bookings are fetched in one `$in`, not one query per row.** At the 200-row cap the naive
   * version is 200 round trips on a screen that loads on every visit. Only the three fields
   * `withRemedy` actually reads are selected.
   *
   * A claim whose booking has gone keeps its row and gets `suggestedRemedy: null` rather than being
   * dropped: a claim nobody can see is worse than one the screen cannot price, and the decision can
   * still be made by hand.
   */
  async listForAdmin(filter: { stage?: ClaimStage; status?: string } = {}) {
    const q: Record<string, unknown> = { claimStage: { $exists: true } };
    if (filter.stage) q.claimStage = filter.stage;
    if (filter.status) q.status = filter.status;
    const rows = await DisputeModel.find(q)
      .sort({ createdAt: -1 })
      .populate("reportedBy", "firstName lastName email")
      .populate("reportedAgainst", "firstName lastName email")
      .limit(200)
      .lean();

    const bookingIds = [...new Set(rows.map((r) => String(getId(r.booking))).filter(Boolean))];
    const bookings = bookingIds.length
      ? await BookingModel.find({ _id: { $in: bookingIds } })
          .select("pricing totalDays handover")
          .lean()
      : [];
    const bookingById = new Map(bookings.map((b) => [String(b._id), b]));

    /**
     * **Evidence is signed here, or every image on the screen answers 403.**
     *
     * `disputes/<id>/evidence` is deliberately absent from the bucket policy — it is damage claims
     * and quasi-legal material, not catalogue photos — so a raw URL is readable by nobody. This path
     * went straight to `.lean()` and returned the stored URLs, which is exactly how booking condition
     * photos were broken for months: uploaded fine, stored fine, and 403 to every viewer.
     *
     * Signed in one pass over the page rather than per row on open, because the queue shows
     * thumbnails. `signUrls` presigns locally, so this is arithmetic rather than round trips.
     * A signing failure falls back to the raw URL — a broken image beats a broken queue — which is
     * what `signUrls` already does internally.
     */
    const signedByRow = new Map<string, string[]>();
    await Promise.all(
      rows.map(async (r) => {
        const urls = (r.evidence as string[] | undefined) ?? [];
        if (urls.length) {
          signedByRow.set(String(r._id), await signUrls(urls, EVIDENCE_URL_TTL_SECONDS));
        }
      })
    );

    return rows.map((r) => {
      const signed = signedByRow.get(String(r._id));
      if (signed) {
        (r as unknown as Record<string, unknown>).evidence = signed;
        (r as unknown as Record<string, unknown>).evidenceUrlsExpireAt = new Date(
          Date.now() + EVIDENCE_URL_TTL_SECONDS * 1000
        );
      }
      const booking = bookingById.get(String(getId(r.booking)));
      const base = {
        ...r,
        responseOverdue:
          !r.response?.at && r.respondBy ? Date.now() > new Date(r.respondBy).getTime() : false,
        freezesPayout: r.claimStage
          ? PAYOUT_FREEZING_STAGES.includes(r.claimStage) &&
            ["open", "under_review"].includes(r.status)
          : false,
      };
      if (!booking) return { ...base, suggestedRemedy: null };

      // `withRemedy` recomputes `freezesPayout` from the stage alone; the row's own value above also
      // accounts for the status, so a decided claim does not read as still freezing anything. Spread
      // in this order so the narrower one wins.
      const { freezesPayout: _stageOnly, ...withSuggestion } = this.withRemedy(
        base as unknown as Record<string, unknown>,
        booking as never,
        null
      );
      return { ...withSuggestion, freezesPayout: base.freezesPayout };
    });
  }

  /** The stage's own window. Each is a different question, so each gets its own sentence. */
  private async assertInWindow(
    stage: ClaimStage,
    booking: {
      status: string;
      handover?: { at?: Date | null } | null;
      returned?: { at?: Date | null } | null;
      startDate?: Date | null;
      pickupTimeFrom?: string | null;
    },
    item: { location?: unknown } | null
  ) {
    const now = Date.now();

    if (stage === "at_pickup") {
      const handoverAt = booking.handover?.at;
      if (handoverAt) {
        const hours = (now - new Date(handoverAt).getTime()) / HOUR_MS;
        if (hours > AT_PICKUP_WINDOW_HOURS) {
          throw new AppError(
            `A pickup claim has to be raised within ${AT_PICKUP_WINDOW_HOURS} hours of the ` +
              "handover. After that it is a problem during the rental, which is refunded for the " +
              "days you did not get rather than in full.",
            HTTP_STATUS.BAD_REQUEST
          );
        }
        return;
      }
      /**
       * No handover recorded. That is the "it was never given to me" case, so it is allowed — but
       * only once the rental was due to start, read through `rentalStartsAt` rather than off
       * `startDate` (DO-NOT #16). Before then nothing has failed yet; the owner still has time.
       */
      const startsAt = rentalStartsAt(booking as never, (item?.location as never) ?? null).at;
      if (now < startsAt.getTime()) {
        throw new AppError(
          "This rental has not started yet, so there is nothing to claim about. If the owner " +
            "cannot hand the item over, cancel instead.",
          HTTP_STATUS.BAD_REQUEST
        );
      }
      return;
    }

    if (stage === "during_rental") {
      if (!booking.handover?.at) {
        throw new AppError(
          "No handover is recorded for this rental, so a mid-rental fault cannot be the problem. " +
            "If the item was never given to you, raise a pickup claim.",
          HTTP_STATUS.BAD_REQUEST
        );
      }
      if (booking.returned?.at) {
        throw new AppError(
          "This item is already back, so claim after the return instead.",
          HTTP_STATUS.BAD_REQUEST
        );
      }
      return;
    }

    const returnedAt = booking.returned?.at;
    if (!returnedAt) {
      throw new AppError(
        "No return is recorded yet, so the claim window has not started.",
        HTTP_STATUS.BAD_REQUEST
      );
    }
    const hours = (now - new Date(returnedAt).getTime()) / HOUR_MS;
    if (hours > AFTER_RETURN_WINDOW_HOURS) {
      throw new AppError(
        `The ${AFTER_RETURN_WINDOW_HOURS}-hour window to claim after a return has passed.`,
        HTTP_STATUS.BAD_REQUEST
      );
    }
  }

  /** Attach the suggested remedy, so the admin screen and the claimant see the same reasoning. */
  private withRemedy(
    claim: Record<string, unknown>,
    booking: { pricing?: unknown; totalDays?: number | null; handover?: { at?: Date | null } | null },
    _item: unknown
  ) {
    const stage = claim.claimStage as ClaimStage;
    let usedDays = 0;
    if (stage === "during_rental" && booking.handover?.at) {
      usedDays = Math.floor(
        (Date.now() - new Date(booking.handover.at).getTime()) / (24 * HOUR_MS)
      );
    }
    return {
      ...claim,
      suggestedRemedy: claimRemedyFor({
        pricing: booking.pricing as never,
        stage,
        reason: String(claim.reason),
        totalDays: booking.totalDays ?? null,
        usedDays,
      }),
      freezesPayout: PAYOUT_FREEZING_STAGES.includes(stage),
    };
  }
}

export const claimService = new ClaimService();
