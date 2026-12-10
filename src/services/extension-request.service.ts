import mongoose from "mongoose";
import { BookingModel, LIVE_BOOKING_STATUSES } from "../models/booking.model";
import { ItemModel } from "../models/item.model";
import { ExtensionRequestModel } from "../models/extension-request.model";
import { BookingRepository } from "../repository/booking.repository";
import { AppError } from "../middleware/error.middleware";
import { HTTP_STATUS } from "../config/constants";
import { getId } from "../helpers/id.helper";
import { calculatePriceBreakdown } from "../helpers/pricing.helper";
import { depositFor } from "../helpers/deposit.helper";
import { rentalEndsAt } from "../helpers/cancellation.helper";
import {
  notifyExtensionRequested,
  notifyExtensionDecided,
} from "../helpers/notification.triggers";
import { logger } from "../config/logger";

const bookingRepo = new BookingRepository();

/**
 * "Request an extension" — section 3. *"Renter asks, owner accepts, extra days charged as a normal
 * rental."*
 *
 * Three things make this more than a request/approve form, and each is a way it could go wrong:
 *
 * 1. **An extension occupies dates.** Approving one without checking is a double booking by another
 *    route — the same bug `createBooking` had, arriving through a door nobody was watching.
 * 2. **Extra days are priced at the booking's model**, not the current default. A rental agreed in
 *    September extends at September prices, and at the daily rate stored on the booking rather than
 *    whatever the owner has since changed their listing to.
 * 3. **A longer rental needs a longer deposit hold**, and a hold only lasts about seven days. The
 *    owner is told when approving would push it past that, which is §2.3's warning applied to the
 *    same underlying limit.
 */
export class ExtensionRequestService {
  /** The renter asks. */
  async request(
    bookingId: string,
    renterId: string,
    requestedEndDate: Date,
    message?: string
  ) {
    const booking = await BookingModel.findById(bookingId)
      .select("renter owner item status startDate endDate pickupTimeTo pricing depositHold")
      .lean();
    if (!booking) throw new AppError("Booking not found", HTTP_STATUS.NOT_FOUND);
    if (getId(booking.renter) !== renterId) {
      throw new AppError("Only the renter can ask for an extension", HTTP_STATUS.FORBIDDEN);
    }

    /**
     * Only while the rental is live. Extending a finished rental is not an extension, it is a new
     * booking — and extending a cancelled one is nothing at all.
     */
    if (!LIVE_BOOKING_STATUSES.includes(booking.status as never)) {
      throw new AppError(
        `This rental is "${booking.status}", so it cannot be extended. Book it again instead.`,
        HTTP_STATUS.BAD_REQUEST
      );
    }

    const currentEnd = new Date(booking.endDate);
    const wanted = new Date(requestedEndDate);
    if (!(wanted.getTime() > currentEnd.getTime())) {
      throw new AppError(
        "The new end date has to be after the current one. To return early, just return it — " +
          "an early return is not an extension.",
        HTTP_STATUS.BAD_REQUEST
      );
    }

    /**
     * **Counted in calendar days, not by dividing milliseconds.**
     *
     * `Math.ceil((wanted - currentEnd) / DAY)` looks right and overcharges by a day almost every
     * time: a client asking for "two more days" sends an instant computed a few milliseconds after
     * the one on the booking, so the difference is two days *and change* and the ceiling makes it
     * three. The suite caught it asking for 2 and being quoted 3.
     *
     * Comparing UTC calendar dates is also what the rest of the system does with these fields —
     * `startDate` and `endDate` are stored at 00:00 UTC as dates rather than instants, which is why
     * `rentalEndsAt` rebuilds the time of day from the listing's own clock.
     */
    const utcMidnight = (d: Date) =>
      Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    const extraDays = Math.round(
      (utcMidnight(wanted) - utcMidnight(currentEnd)) / (24 * 60 * 60 * 1000)
    );
    if (extraDays < 1) {
      throw new AppError(
        "An extension has to add at least one whole day.",
        HTTP_STATUS.BAD_REQUEST
      );
    }

    /**
     * **Is the item even free?** Checked before the renter is quoted, because being told "$57.50"
     * and then refused is worse than being told no immediately. Checked again at approval, because
     * somebody else may book the dates in between.
     */
    const taken = await bookingRepo.hasConflict(
      getId(booking.item),
      new Date(currentEnd.getTime() + 1),
      wanted,
      bookingId
    );
    if (taken) {
      throw new AppError(
        "Somebody else has already booked this item for those dates.",
        HTTP_STATUS.CONFLICT
      );
    }

    const priced = this.priceExtraDays(booking, extraDays);
    const item = await ItemModel.findById(booking.item).select("title depositAmount location").lean();

    /** §2.3's limit, applied to the longer rental an approval would create. */
    const deposit = depositFor(
      { ...(booking as object), endDate: wanted } as never,
      (item?.depositAmount as number | undefined) ?? null,
      (item?.location as never) ?? null
    );

    let created;
    try {
      created = await ExtensionRequestModel.create({
        booking: new mongoose.Types.ObjectId(bookingId),
        renter: new mongoose.Types.ObjectId(renterId),
        owner: new mongoose.Types.ObjectId(getId(booking.owner)),
        item: new mongoose.Types.ObjectId(getId(booking.item)),
        requestedEndDate: wanted,
        extraDays,
        extraCostCents: priced.extraCostCents,
        ownerEarningsCents: priced.ownerEarningsCents,
        breakdown: priced.breakdown,
        pricingModel: priced.model,
        message: message?.trim() || undefined,
        exceedsDepositHoldWindow: deposit.exceedsHoldWindow,
        status: "pending",
      });
    } catch (err: any) {
      // The unique partial index, not a preceding read: two taps cannot open two requests.
      if (err?.code === 11000) {
        throw new AppError(
          "You already have an extension request waiting on the owner for this rental.",
          HTTP_STATUS.CONFLICT
        );
      }
      throw err;
    }

    notifyExtensionRequested(
      getId(booking.owner),
      item?.title ?? "your item",
      extraDays,
      priced.ownerEarningsCents,
      bookingId
    ).catch(() => {});

    return created;
  }

  /**
   * The owner decides.
   *
   * **Approving moves the booking's end date and nothing else.** The extra days are charged as a
   * normal rental, which means through the ordinary payment path — this does not reach for a card.
   * Charging here would be a second money path doing the same job as `createPaymentIntent`, and the
   * two would drift.
   */
  async decide(
    requestId: string,
    ownerId: string,
    approve: boolean,
    note?: string
  ) {
    const request = await ExtensionRequestModel.findById(requestId).lean();
    if (!request) throw new AppError("Extension request not found", HTTP_STATUS.NOT_FOUND);
    if (String(request.owner) !== ownerId) {
      throw new AppError("Only the owner can decide this", HTTP_STATUS.FORBIDDEN);
    }
    if (request.status !== "pending") {
      throw new AppError(
        `This request was already ${request.status}.`,
        HTTP_STATUS.CONFLICT
      );
    }
    if (!approve && !note?.trim()) {
      throw new AppError(
        "Say why you are declining — the renter is planning around this answer.",
        HTTP_STATUS.BAD_REQUEST
      );
    }

    const booking = await BookingModel.findById(request.booking)
      .select("status endDate item totalDays")
      .lean();
    if (!booking) throw new AppError("Booking not found", HTTP_STATUS.NOT_FOUND);

    if (approve) {
      if (!LIVE_BOOKING_STATUSES.includes(booking.status as never)) {
        throw new AppError(
          `This rental is "${booking.status}" now, so it can no longer be extended.`,
          HTTP_STATUS.BAD_REQUEST
        );
      }
      /**
       * **Re-checked at approval.** Somebody else may have booked the dates since the renter asked,
       * and approving then would double-book the item — the same failure `createBooking` had, through
       * a door nobody was watching.
       */
      const taken = await bookingRepo.hasConflict(
        getId(booking.item),
        new Date(new Date(booking.endDate).getTime() + 1),
        new Date(request.requestedEndDate),
        String(request.booking)
      );
      if (taken) {
        throw new AppError(
          "Those dates have been booked by somebody else since this was requested.",
          HTTP_STATUS.CONFLICT
        );
      }
    }

    // Claim the decision atomically, so two taps cannot both decide it.
    const decided = await ExtensionRequestModel.findOneAndUpdate(
      { _id: requestId, status: "pending" },
      {
        $set: {
          status: approve ? "approved" : "declined",
          decidedBy: new mongoose.Types.ObjectId(ownerId),
          decidedAt: new Date(),
          decisionNote: note?.trim() || undefined,
        },
      },
      { new: true }
    ).lean();
    if (!decided) {
      throw new AppError("This request was decided a moment ago.", HTTP_STATUS.CONFLICT);
    }

    if (approve) {
      /**
       * The booking's end moves, and `totalDays` with it. The **price is not recomputed** — the
       * original rental keeps its agreed figures and the extension's cost lives on the request,
       * which is what `extraCostCents` is for. Rewriting `pricing` here would silently reprice a
       * rental the renter already paid for.
       */
      await BookingModel.updateOne(
        { _id: request.booking },
        {
          $set: {
            endDate: request.requestedEndDate,
            totalDays: (booking.totalDays ?? 0) + request.extraDays,
            extendedAt: new Date(),
          },
        }
      );

      /**
       * The deposit's window moves too, if there is a live hold. Not re-authorized — a hold cannot
       * be extended, and taking a second one is the renewal that is deliberately not built. Pushing
       * `holdUntil` out means the release job waits, which is right; whether the authorization
       * actually survives that long is what the owner was warned about.
       */
      const item = await ItemModel.findById(booking.item).select("location").lean();
      const extended = await BookingModel.findById(request.booking)
        .select("startDate endDate pickupTimeTo depositHold")
        .lean();
      if (extended?.depositHold?.status === "authorized") {
        const end = rentalEndsAt(extended as never, (item?.location as never) ?? null);
        await BookingModel.updateOne(
          { _id: request.booking, "depositHold.status": "authorized" },
          {
            $set: {
              "depositHold.holdUntil": new Date(end.at.getTime() + 3 * 24 * 60 * 60 * 1000),
            },
          }
        );
      }
    }

    const item = await ItemModel.findById(request.item).select("title").lean();
    notifyExtensionDecided(
      String(request.renter),
      item?.title ?? "your rental",
      approve,
      request.extraDays,
      request.extraCostCents,
      note?.trim() ?? null,
      String(request.booking)
    ).catch(() => {});

    return decided;
  }

  /** The renter changes their mind before the owner answers. */
  async withdraw(requestId: string, renterId: string) {
    const withdrawn = await ExtensionRequestModel.findOneAndUpdate(
      { _id: requestId, renter: renterId, status: "pending" },
      { $set: { status: "withdrawn" } },
      { new: true }
    ).lean();
    if (!withdrawn) {
      throw new AppError(
        "There is no pending extension request of yours to withdraw.",
        HTTP_STATUS.NOT_FOUND
      );
    }
    return withdrawn;
  }

  /** Both sides see their own, each tagged with which side they are on. */
  async listMine(userId: string, role: "renter" | "owner" | "all" = "all") {
    const filter =
      role === "renter"
        ? { renter: userId }
        : role === "owner"
          ? { owner: userId }
          : { $or: [{ renter: userId }, { owner: userId }] };
    const rows = await ExtensionRequestModel.find(filter)
      .sort({ createdAt: -1 })
      .populate("item", "title photos")
      .lean();
    return rows.map((r) => ({
      ...r,
      myRole: String(r.renter) === userId ? "renter" : "owner",
    }));
  }

  /**
   * What the extra days cost, priced as a normal rental.
   *
   * Uses the **booking's** daily rate and pricing model, not the listing's current price or the
   * current default model. A rental agreed in September extends at September prices, and an owner
   * who raised their rate yesterday does not get to reprice a rental already under way.
   */
  private priceExtraDays(
    booking: { pricing?: Record<string, unknown> },
    extraDays: number
  ): {
    extraCostCents: number;
    ownerEarningsCents: number;
    breakdown: Record<string, number>;
    model: string;
  } {
    const pricing = (booking.pricing ?? {}) as {
      dailyRate?: number;
      model?: string;
      taxBase?: string;
    };
    const dailyRate = Number(pricing.dailyRate ?? 0);
    const model = String(pricing.model ?? "2026-09");

    const breakdown = calculatePriceBreakdown({
      dailyRate,
      totalDays: extraDays,
      deliveryFee: 0,
      model: model as never,
      ...(pricing.taxBase ? { taxBase: pricing.taxBase as never } : {}),
    });

    return {
      extraCostCents: Math.round(breakdown.totalAmount * 100),
      ownerEarningsCents: Math.round((breakdown.ownerPayout?.amount ?? 0) * 100),
      breakdown: {
        rentalCents: Math.round((breakdown.rentalAmount ?? 0) * 100),
        feeCents: Math.round((breakdown.renterFee?.amount ?? 0) * 100),
        taxCents: Math.round((breakdown.taxTotal ?? 0) * 100),
      },
      model,
    };
  }
}

export const extensionRequestService = new ExtensionRequestService();
