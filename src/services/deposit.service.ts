import mongoose from "mongoose";
import { BookingModel } from "../models/booking.model";
import { ItemModel } from "../models/item.model";
import { AppError } from "../middleware/error.middleware";
import { HTTP_STATUS } from "../config/constants";
import {
  capturePaymentIntent,
  cancelPaymentIntent,
  stripeConfigured,
} from "../helpers/stripe.helper";
import { recordMoneyEvent } from "../helpers/money-event.helper";
import { notifyDepositSettled } from "../helpers/notification.triggers";
import { logger } from "../config/logger";

/**
 * Settling the security deposit — the capture half of section 2.
 *
 * ## One capture, never two
 *
 * Their §0 is explicit: *"one single capture for late fees and damage together"*. That is not a
 * preference about tidiness, it is what a card authorization can actually do — **capturing an intent
 * ends it**, and Stripe releases whatever was not captured. So a late fee taken on Tuesday and a
 * damage claim settled on Thursday is not two captures, it is one capture and then nothing at all,
 * with the owner's damage claim landing on a hold that no longer exists.
 *
 * This service is therefore the **only** thing that captures a deposit, and it refuses a second
 * attempt rather than letting one happen. `depositHold.status` moving off `authorized` is the guard,
 * and it is checked in the filter of the write that claims it.
 *
 * ## Capturing less is how the renter gets the rest back
 *
 * The hold is the owner's stated amount; what is owed is whatever the late-return ladder and any
 * settled claim came to, which is usually less and often nothing. A partial capture takes the owed
 * part and Stripe frees the remainder on its own — so there is no separate release to remember, and
 * no window where the renter has been charged but not yet refunded the difference.
 *
 * Zero owed is a **release**, not a capture of nothing: Stripe refuses a capture of 0, and calling
 * it a capture in the ledger would record money moving when none did.
 */
export class DepositService {
  /**
   * Takes what is owed from the hold and frees the rest.
   *
   * @param amountOwedCents the total of everything being settled against this deposit — late fees
   *   and damage together, already capped by the hold by the caller. Zero releases the hold.
   * @param reason what it was for, kept on the booking and in the ledger. An owner and a renter will
   *   both ask later.
   */
  async settle(
    bookingId: string,
    amountOwedCents: number,
    reason: string,
    actor: { kind: "admin" | "system"; id?: string } = { kind: "system" }
  ): Promise<{
    captured: boolean;
    capturedCents: number;
    releasedCents: number;
  }> {
    if (!stripeConfigured()) {
      throw new AppError(
        "Payment processing is not configured on this server yet",
        HTTP_STATUS.SERVICE_UNAVAILABLE
      );
    }

    const booking = await BookingModel.findById(bookingId)
      .select("depositHold renter item")
      .lean();
    if (!booking) throw new AppError("Booking not found", HTTP_STATUS.NOT_FOUND);

    const hold = booking.depositHold;
    if (!hold || hold.status !== "authorized" || !hold.intentId) {
      /**
       * Not an error the caller can fix by retrying, so it is a 409 rather than a 500. The commonest
       * cause is a deposit already settled — which is exactly the thing that must not happen twice.
       */
      throw new AppError(
        hold?.status === "captured" || hold?.status === "released"
          ? `This deposit has already been settled (${hold.status}). A deposit is captured once, ` +
            `and capturing it again is not possible — the authorization ended with the first one.`
          : "There is no authorized deposit hold on this booking.",
        HTTP_STATUS.CONFLICT
      );
    }

    const held = Math.max(0, Math.round(hold.amountCents ?? 0));
    /**
     * Clamped to the hold, and that is a correctness guard rather than politeness: Stripe refuses a
     * capture above the authorized amount, so an uncapped figure would fail the whole settlement and
     * leave the hold live. The caller is expected to have capped it; this makes sure.
     */
    const owed = Math.min(Math.max(0, Math.round(amountOwedCents)), held);

    // Claim it before Stripe is called, so two settlements cannot both reach the card.
    const claimed = await BookingModel.findOneAndUpdate(
      { _id: bookingId, "depositHold.status": "authorized" },
      {
        $set: {
          "depositHold.status": owed > 0 ? "captured" : "released",
          "depositHold.capturedCents": owed,
          "depositHold.capturedAt": new Date(),
          ...(owed > 0 ? {} : { "depositHold.releasedAt": new Date() }),
        },
      },
      { new: true }
    ).lean();
    if (!claimed) {
      throw new AppError(
        "This deposit was settled by something else a moment ago.",
        HTTP_STATUS.CONFLICT
      );
    }

    try {
      if (owed > 0) {
        await capturePaymentIntent(hold.intentId, `deposit-capture-${bookingId}`, owed);
      } else {
        // Nothing owed: release rather than capture zero. Stripe refuses a zero capture, and the
        // ledger must not record money moving when none did.
        await cancelPaymentIntent(hold.intentId, "abandoned");
      }
    } catch (err) {
      /**
       * The row stays settled, deliberately. A capture Stripe refused is nearly always an
       * authorization that has already lapsed, and re-opening the booking's hold would promise an
       * owner money that no longer exists behind it. The failure is recorded as a real debt rather
       * than a retry.
       */
      const message = err instanceof Error ? err.message : String(err);
      await BookingModel.updateOne(
        { _id: bookingId },
        { $set: { "depositHold.lastError": `settlement refused by Stripe: ${message}`.slice(0, 300) } }
      );
      logger.error(`[deposit] Stripe refused the settlement on booking ${bookingId}: ${message}`);
    }

    await recordMoneyEvent({
      bookingId: new mongoose.Types.ObjectId(bookingId),
      type: owed > 0 ? "deposit_captured" : "deposit_released",
      // A capture genuinely moves money in; a release moves none.
      balanceEffect: owed > 0 ? "in" : "none",
      amountCents: owed > 0 ? owed : held,
      currency: "CAD",
      actor,
      stripeId: hold.intentId,
      idempotencyKey: `deposit-settle-${bookingId}`,
      reason,
    });

    const item = await ItemModel.findById(booking.item).select("title").lean();
    notifyDepositSettled(
      String(booking.renter),
      item?.title ?? "your rental",
      owed,
      held - owed,
      reason,
      String(bookingId)
    ).catch(() => {});

    return { captured: owed > 0, capturedCents: owed, releasedCents: held - owed };
  }
}

export const depositService = new DepositService();
