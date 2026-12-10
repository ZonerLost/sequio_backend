import mongoose from "mongoose";
import { BookingModel } from "../models/booking.model";
import { ItemModel } from "../models/item.model";
import { UserModel } from "../models/user.model";
import { DisputeModel } from "../models/dispute.model";
import { AppError } from "../middleware/error.middleware";
import { HTTP_STATUS } from "../config/constants";
import { getId } from "../helpers/id.helper";
import {
  canReportNotReturned,
  NOT_RETURNED_ESCALATE_AFTER_HOURS,
} from "../helpers/late-fee.helper";
import { notifyItemNotReturned } from "../helpers/notification.triggers";

/**
 * "Item not returned" — section 3.
 *
 * *"Available an hour after the planned end; reminders by notification, email and SMS; after 24
 * hours the renter's account is blocked, the deposit is captured and the case is marked. Reversible
 * if the item turns up."*
 *
 * ## The case is a Dispute, not a new table
 *
 * The client confirmed on 2026-12-09 that the claims process is part of the existing Disputes
 * section, and `item_not_returned` was already one of its reasons. Using it gets three things for
 * nothing: the evidence upload and signed reads, the administrator queue, and — the one that
 * matters most — **`release-deposit-holds` already refuses to release a hold while a dispute is
 * open**. A separate table would have needed that interlock written again, and forgetting it would
 * have released the deposit out from under the case.
 *
 * ## An hour, matching the ladder
 *
 * Reporting opens at the same moment the late-fee ladder stops being free, so an owner is never in
 * the position of being charged nothing *and* unable to say anything. Earlier than that is a renter
 * who is slightly late, which is not a missing item.
 */
export class NotReturnedService {
  /**
   * The owner reports that the item has not come back.
   *
   * Opens the case and starts the 24-hour clock. It does **not** block the renter or touch the
   * deposit — those are the escalation's job, and doing them here would give an owner the power to
   * block somebody's account by pressing a button.
   */
  async report(bookingId: string, ownerId: string, description?: string) {
    const booking = await BookingModel.findById(bookingId)
      .select("owner renter item status startDate endDate pickupTimeTo notReturned")
      .lean();
    if (!booking) throw new AppError("Booking not found", HTTP_STATUS.NOT_FOUND);
    if (getId(booking.owner) !== ownerId) {
      throw new AppError("Only the owner can report an item as not returned", HTTP_STATUS.FORBIDDEN);
    }
    if (booking.status === "cancelled" || booking.status === "declined") {
      throw new AppError(
        "This booking was cancelled, so there is nothing to return.",
        HTTP_STATUS.BAD_REQUEST
      );
    }
    if (booking.notReturned?.reportedAt) {
      throw new AppError("This item is already reported as not returned.", HTTP_STATUS.CONFLICT);
    }

    const item = await ItemModel.findById(booking.item).select("title location").lean();
    const when = canReportNotReturned(booking as never, (item?.location as never) ?? null);
    if (!when.allowed) {
      throw new AppError(
        `An item can be reported as not returned an hour after the rental was due back. ` +
          `This one is due in about ${Math.abs(Math.round(when.reportableInHours * 10) / 10)} ` +
          `hour(s).`,
        HTTP_STATUS.BAD_REQUEST
      );
    }

    /**
     * The dispute is created first, because it is the thing that keeps the deposit from being
     * released. If the booking write below failed we would rather have a case with no marker than a
     * marker with no case — the second would let the hold lapse.
     */
    const dispute = await DisputeModel.create({
      booking: new mongoose.Types.ObjectId(bookingId),
      reportedBy: new mongoose.Types.ObjectId(ownerId),
      reportedAgainst: new mongoose.Types.ObjectId(getId(booking.renter)),
      reason: "item_not_returned",
      description:
        description?.trim() ||
        "The renter has not returned this item and the rental period has ended.",
      status: "open",
    });

    const escalatesAt = new Date(
      Date.now() + NOT_RETURNED_ESCALATE_AFTER_HOURS * 3_600_000
    );

    await BookingModel.updateOne(
      { _id: bookingId, "notReturned.reportedAt": { $exists: false } },
      {
        $set: {
          notReturned: {
            reportedAt: new Date(),
            reportedBy: new mongoose.Types.ObjectId(ownerId),
            dispute: dispute._id,
            escalatesAt,
            hoursLateAtReport: when.hoursLate,
          },
        },
      }
    );

    notifyItemNotReturned(
      getId(booking.renter),
      item?.title ?? "the item",
      NOT_RETURNED_ESCALATE_AFTER_HOURS,
      bookingId
    ).catch(() => {});

    return { disputeId: String(dispute._id), escalatesAt, hoursLate: when.hoursLate };
  }

  /**
   * The item turned up. Undoes the consequences — their *"reversible if the item turns up"*.
   *
   * **It does not undo a capture.** A captured deposit is money that has moved, and giving it back
   * is a refund decided by a human against what was actually owed: the item came back three days
   * late, so some of the late fee may well stand. The block is lifted, the case is closed, and what
   * to return is left to the administrator looking at it — which is honest rather than tidy.
   */
  async markReturned(bookingId: string, adminId: string, note: string) {
    const booking = await BookingModel.findById(bookingId)
      .select("renter notReturned depositHold")
      .lean();
    if (!booking) throw new AppError("Booking not found", HTTP_STATUS.NOT_FOUND);
    if (!booking.notReturned?.reportedAt) {
      throw new AppError("This item was not reported as not returned.", HTTP_STATUS.BAD_REQUEST);
    }

    await BookingModel.updateOne(
      { _id: bookingId },
      {
        $set: {
          "notReturned.resolvedAt": new Date(),
          "notReturned.resolvedBy": new mongoose.Types.ObjectId(adminId),
          "notReturned.resolutionNote": note,
        },
      }
    );

    // Lift the block. Unset rather than dated, so "not blocked" is an absence (DO-NOT #13).
    await UserModel.updateOne(
      { _id: booking.renter },
      { $unset: { rentingBlockedSince: "", rentingBlockedReason: "" } }
    );

    if (booking.notReturned.dispute) {
      await DisputeModel.updateOne(
        { _id: booking.notReturned.dispute, status: { $in: ["open", "under_review"] } },
        {
          $set: {
            status: "closed",
            adminNote: `Item returned. ${note}`,
            resolvedBy: new mongoose.Types.ObjectId(adminId),
            resolvedAt: new Date(),
          },
        }
      );
    }

    return {
      unblocked: true,
      /**
       * Said plainly rather than implied: if the deposit was already captured, this did not give it
       * back. An administrator reading "unblocked: true" should not assume the money question is
       * also settled.
       */
      depositAlreadyCaptured: booking.depositHold?.status === "captured",
      capturedCents: booking.depositHold?.capturedCents ?? 0,
    };
  }
}

export const notReturnedService = new NotReturnedService();
