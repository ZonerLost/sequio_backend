/**
 * Every notification this platform sends, as a function the services call.
 *
 * **The text is not here any more.** It lives in `src/i18n/notifications.ts`, in English and
 * French, and each function below names a key instead of a sentence. That move is what makes a
 * French renter read a French notification: the language is the *recipient's*, looked up inside
 * `notificationService.send()`, and the caller — a service, or a scheduler job with no request to
 * read a header from — never has to know which language anybody reads.
 *
 * Two rules when adding one:
 *
 * - **Add the key to the catalogue first**, in both languages. `tsc` refuses an unknown key, which
 *   is the point: a notification shipped English-only is not noticed by anyone who reads English.
 * - **Never pass a pre-built sentence.** Pass the pieces as `params`. A caller that formats
 *   `"$12.00"` or `"3 hours"` itself has made an English decision the French string cannot undo —
 *   that is why `formatMoney` takes the language and why `settlementMessageFor` returns a key and
 *   parameters rather than a string.
 */
import { notificationService } from "../services/notification.service";

// Called after booking is created
export async function notifyBookingRequest(
  ownerId: string,
  renterName: string,
  itemTitle: string,
  bookingId: string
): Promise<void> {
  await notificationService.send({
    userId: ownerId,
    type: "booking_request",
    i18n: { key: "booking_request", params: { renterName, itemTitle } },
    data: { bookingId, screen: "booking_detail" },
  });
}

/**
 * A deferred capture declined. The renter has 24 hours to fix their card (their §0).
 *
 * The renter only — the owner has nothing to do about somebody else's card, and telling them a
 * payment failed 48 hours out would read as "your rental is falling through" when it may well not.
 * They are told only if the grace actually runs out.
 */
export async function notifyCaptureFailed(
  renterId: string,
  itemTitle: string,
  bookingId: string
): Promise<void> {
  await notificationService.send({
    userId: renterId,
    type: "payment_failed",
    i18n: { key: "capture_failed", params: { itemTitle } },
    data: { bookingId, screen: "booking_detail" },
  });
}

/**
 * The 24 hours ran out and the booking was cancelled for non-payment.
 *
 * **Both parties, with different sentences.** The renter needs to know their hold is released; the
 * owner needs to know their dates are free and that this does not count against them — an owner
 * who reads "a booking was cancelled" and assumes it is a strike has been misinformed by us.
 */
export async function notifyBookingCancelledUnpaid(
  renterId: string,
  ownerId: string,
  itemTitle: string,
  bookingId: string
): Promise<void> {
  await Promise.all([
    notificationService.send({
      userId: renterId,
      type: "booking_cancelled",
      i18n: { key: "booking_cancelled_unpaid", params: { itemTitle } },
      data: { bookingId, screen: "booking_detail" },
    }),
    notificationService.send({
      userId: ownerId,
      type: "booking_cancelled",
      i18n: { key: "booking_cancelled_unpaid_owner", params: { itemTitle } },
      data: { bookingId, screen: "booking_detail" },
    }),
  ]);
}

/**
 * Section 4: a claim was raised against somebody.
 *
 * The reply deadline is formatted by `notificationService` from the date, not here - a caller that
 * formatted it has already picked a language, which is the mistake the whole `i18n` argument exists
 * to prevent.
 */
export async function notifyClaimOpened(
  userId: string,
  itemTitle: string,
  stage: string,
  respondBy: Date,
  claimId: string
): Promise<void> {
  await notificationService.send({
    userId,
    type: "dispute_opened",
    i18n: {
      key: "claim_opened",
      params: { itemTitle },
      // Through `dates`, not `params`: formatting it here would pick a language before the
      // recipient was looked up, which is the whole reason that field exists.
      dates: { respondBy },
    },
    data: { disputeId: claimId, claimStage: stage, screen: "dispute_detail" },
  });
}

/** The other side answered - told to the claimant. */
export async function notifyClaimResponse(
  claimantId: string,
  bookingId: string,
  claimId: string
): Promise<void> {
  await notificationService.send({
    userId: claimantId,
    type: "dispute_opened",
    i18n: { key: "claim_response_received", params: {} },
    data: { disputeId: claimId, bookingId, screen: "dispute_detail" },
  });
}

/**
 * Decided - to both parties, in the same words.
 *
 * `inFavourOf` rides in `data` rather than the sentence on purpose. A body that said "decided in
 * your favour" to one and "decided against you" to the other would be two accounts of one ruling,
 * and the reasoning that makes a decision defensible is on the screen, not in a push.
 */
export async function notifyClaimDecided(
  userId: string,
  itemTitle: string,
  inFavourOf: string,
  claimId: string
): Promise<void> {
  await notificationService.send({
    userId,
    type: "dispute_resolved",
    i18n: { key: "claim_decided", params: { itemTitle } },
    data: { disputeId: claimId, inFavourOf, screen: "dispute_detail" },
  });
}

/**
 * Section 9's inspection reminders, one call for all three stages.
 *
 * One function rather than three, because the only thing that differs is the key: a stage is not a
 * different kind of event, and three near-identical triggers would drift the moment one of them was
 * edited.
 */
export async function notifyInspectionStage(
  userId: string,
  itemTitle: string,
  key:
    | "inspection_reminder_12h"
    | "inspection_reminder_22h"
    | "inspection_window_closed_owner"
    | "inspection_window_closed_renter",
  bookingId: string
): Promise<void> {
  await notificationService.send({
    userId,
    /**
     * One type for all four. `booking_completed` was the tempting choice for the close, and it
     * would be a lie: the booking is **not** complete, auto-completion is not built, and what marks
     * a rental complete is still an open question with the client. A type that says "completed"
     * would have the app render a finished rental on the strength of a reminder.
     */
    type: "inspection_reminder",
    i18n: { key, params: { itemTitle } },
    data: { bookingId, screen: "booking_detail" },
  });
}

/**
 * The renter wants longer — told to the owner.
 *
 * Carries what the **owner would earn**, not what the renter would pay. Those are different numbers
 * and showing an owner the renter's total invites them to think that is their share.
 */
export async function notifyExtensionRequested(
  ownerId: string,
  itemTitle: string,
  days: number,
  ownerEarningsCents: number,
  bookingId: string
): Promise<void> {
  await notificationService.send({
    userId: ownerId,
    type: "booking_request",
    i18n: {
      key: "extension_requested",
      params: { itemTitle, days },
      money: { earnings: ownerEarningsCents },
    },
    data: { bookingId, screen: "booking_detail" },
  });
}

/**
 * The owner's answer — told to the renter, with the owner's reason when it is a no.
 *
 * A renter planning around the answer and refused in silence contacts support; refused with a
 * reason, they return the item on time. Which is the whole point of telling them at all.
 */
export async function notifyExtensionDecided(
  renterId: string,
  itemTitle: string,
  approved: boolean,
  days: number,
  extraCostCents: number,
  note: string | null,
  bookingId: string
): Promise<void> {
  await notificationService.send({
    userId: renterId,
    type: approved ? "booking_accepted" : "booking_declined",
    i18n: approved
      ? {
          key: "extension_approved",
          params: { itemTitle, days },
          money: { amount: extraCostCents },
        }
      : {
          key: "extension_declined",
          params: { itemTitle, note: note ?? "no reason given" },
        },
    data: { bookingId, screen: "booking_detail" },
  });
}

/**
 * The owner has reported the item as not returned.
 *
 * The renter only. The owner already knows — they pressed the button — and the point of this message
 * is to get the item back, so it names the deadline and what to do about it.
 */
export async function notifyItemNotReturned(
  renterId: string,
  itemTitle: string,
  hours: number,
  bookingId: string
): Promise<void> {
  await notificationService.send({
    userId: renterId,
    type: "dispute_opened",
    i18n: { key: "item_not_returned", params: { itemTitle, hours } },
    data: { bookingId, screen: "booking_detail" },
  });
}

/**
 * The deposit was settled — part taken, the rest freed.
 *
 * **Both figures go to the renter**, because being told only what was taken leaves them not knowing
 * whether the rest is coming back. The reason goes too: a charge against a deposit with no
 * explanation is the sort of thing that becomes a chargeback.
 */
export async function notifyDepositSettled(
  renterId: string,
  itemTitle: string,
  capturedCents: number,
  releasedCents: number,
  reason: string,
  bookingId: string
): Promise<void> {
  await notificationService.send({
    userId: renterId,
    type: "payment_received",
    i18n: {
      key: "deposit_settled",
      params: { itemTitle, reason },
      money: { amount: capturedCents, released: releasedCents },
    },
    data: { bookingId, screen: "booking_detail" },
  });
}

/**
 * **A held card was captured** — the renter's money has actually moved.
 *
 * Renter only, and that is a decision rather than an omission. The owner's position does not change
 * at capture: under the platform charge model they are paid when the rental *ends*, so a
 * "payment received" at this moment would tell them money is theirs when it is not — the mistake
 * `settlement` already taught us. What the owner needs between authorization and capture is that
 * the booking is confirmed, which `booking_accepted` already said.
 */
export async function notifyPaymentCaptured(
  renterId: string,
  itemTitle: string,
  amountCents: number,
  bookingId: string
): Promise<void> {
  await notificationService.send({
    userId: renterId,
    type: "payment_captured",
    i18n: {
      key: "payment_captured",
      params: { itemTitle },
      money: { amount: amountCents },
    },
    data: { bookingId, screen: "booking_detail" },
  });
}

/**
 * The deposit hold was released.
 *
 * The renter only — the owner has nothing to do about it, and telling them "the deposit is gone"
 * would read as a loss rather than the ordinary end of a rental that went fine.
 *
 * The amount goes through `money` so it is formatted in the recipient's locale: cents in, a
 * formatted figure out. Passing a pre-formatted string would mean choosing a language at the call
 * site, which is the mistake `send()` takes `i18n` to avoid.
 */
export async function notifyDepositReleased(
  renterId: string,
  itemTitle: string,
  amountCents: number,
  bookingId: string
): Promise<void> {
  await notificationService.send({
    userId: renterId,
    type: "payment_received",
    i18n: {
      key: "deposit_released",
      params: { itemTitle },
      money: { amount: amountCents },
    },
    data: { bookingId, screen: "booking_detail" },
  });
}

/**
 * An instant listing was booked — the owner is **told**, not asked.
 *
 * Separate from `notifyBookingRequest` on purpose. That one says somebody *wants* to rent the item
 * and sends the owner to a screen with Accept and Decline on it; on an instant booking neither
 * button can do anything, because the rental is already confirmed. Reusing it would be a prompt to
 * take an action that does not exist.
 */
export async function notifyInstantBooking(
  ownerId: string,
  renterName: string,
  itemTitle: string,
  bookingId: string
): Promise<void> {
  await notificationService.send({
    userId: ownerId,
    type: "booking_accepted",
    i18n: { key: "instant_booking_owner", params: { renterName, itemTitle } },
    data: { bookingId, screen: "booking_detail" },
  });
}

// Called after owner accepts booking
export async function notifyBookingAccepted(
  renterId: string,
  itemTitle: string,
  bookingId: string
): Promise<void> {
  await notificationService.send({
    userId: renterId,
    type: "booking_accepted",
    i18n: { key: "booking_accepted", params: { itemTitle } },
    data: { bookingId, screen: "booking_detail" },
  });
}

// Called after owner declines booking
export async function notifyBookingDeclined(
  renterId: string,
  itemTitle: string,
  bookingId: string
): Promise<void> {
  await notificationService.send({
    userId: renterId,
    type: "booking_declined",
    i18n: { key: "booking_declined", params: { itemTitle } },
    data: { bookingId, screen: "booking_detail" },
  });
}

// Called after renter cancels booking
export async function notifyBookingCancelled(
  ownerId: string,
  renterName: string,
  itemTitle: string,
  bookingId: string
): Promise<void> {
  await notificationService.send({
    userId: ownerId,
    type: "booking_cancelled",
    i18n: { key: "booking_cancelled", params: { renterName, itemTitle } },
    data: { bookingId, screen: "booking_detail" },
  });
}

/**
 * Called when either party contests a recorded return time.
 *
 * The reason is the other party's own words and is passed through untranslated — it is
 * user-generated content, which the client's localization document is explicit about leaving
 * alone.
 */
export async function notifyReturnTimeDisputed(
  userId: string,
  bookingId: string,
  reason: string
): Promise<void> {
  if (!userId) return;
  await notificationService.send({
    userId,
    type: "return_time_disputed",
    i18n: { key: "return_time_disputed", params: { reason } },
    data: { bookingId, screen: "booking_detail" },
  });
}

/**
 * Called when an administrator cancels a booking.
 *
 * Both parties are told, and the reason is included: a cancellation nobody asked for is confusing
 * enough without it being unexplained, and the renter needs to know a booking they paid for is off.
 */
export async function notifyBookingCancelledByOwner(
  userId: string,
  itemTitle: string,
  bookingId: string,
  explanation: string,
  refunded: boolean
): Promise<void> {
  if (!userId) return;
  await notificationService.send({
    userId,
    type: "owner_cancelled",
    i18n: {
      key: refunded ? "owner_cancelled_refunded" : "owner_cancelled_pending",
      params: { itemTitle, explanation },
    },
    data: { bookingId, screen: "booking_detail" },
  });
}

/**
 * Tells an owner where they stand after cancelling.
 *
 * Deliberately explicit about the count and what comes next. A warning nobody understood is a
 * suspension that arrives as a surprise, and the appeal route has to be obvious.
 */
export async function notifyOwnerStrike(
  userId: string,
  outcome: "warning" | "final_warning" | "suspension",
  strikeNumber: number,
  suspensionDays: number
): Promise<void> {
  if (!userId) return;
  const key =
    outcome === "suspension"
      ? "owner_strike_suspension"
      : outcome === "final_warning"
        ? "owner_strike_final_warning"
        : "owner_strike_warning";

  await notificationService.send({
    userId,
    type: "owner_strike",
    i18n: { key, params: { suspensionDays } },
    data: { strikeNumber: String(strikeNumber), screen: "my_listings" },
  });
}

export async function notifyBookingCancelledByAdmin(
  userIds: string[],
  itemTitle: string,
  bookingId: string,
  reason: string
): Promise<void> {
  await Promise.all(
    userIds.filter(Boolean).map((userId) =>
      notificationService.send({
        userId,
        type: "booking_cancelled",
        i18n: { key: "booking_cancelled_by_admin", params: { itemTitle, reason } },
        data: { bookingId, screen: "booking_detail" },
      })
    )
  );
}

// Called after booking is completed
export async function notifyBookingCompleted(
  renterId: string,
  itemTitle: string,
  bookingId: string
): Promise<void> {
  await notificationService.send({
    userId: renterId,
    type: "booking_completed",
    i18n: { key: "booking_completed", params: { itemTitle } },
    data: { bookingId, screen: "review" },
  });
}

/**
 * Called after a review is submitted.
 *
 * The star count picks a plural form, and French and English disagree about which — see `plural()`.
 * The language is the recipient's, so the form has to be chosen against it rather than against the
 * server's default.
 */
export async function notifyReviewReceived(
  revieweeId: string,
  reviewerName: string,
  rating: number
): Promise<void> {
  await notificationService.send({
    userId: revieweeId,
    type: "review_received",
    i18n: {
      key: "review_received_other",
      params: { reviewerName, rating },
      pluralOn: { count: rating, one: "review_received_one", other: "review_received_other" },
    },
    data: { screen: "profile" },
  });
}

// Called after a message is sent
export async function notifyMessageReceived(
  recipientId: string,
  senderName: string,
  conversationId: string
): Promise<void> {
  await notificationService.send({
    userId: recipientId,
    type: "message_received",
    i18n: { key: "message_received", params: { senderName } },
    data: { conversationId, screen: "chat" },
  });
}

/**
 * The four shapes a cancellation settlement takes.
 *
 * Amounts stay in **integer cents** right up to the send, where the recipient's language is known.
 * The previous version of this built an English sentence inside `cancellation.service.ts`, which is
 * why that service had its own `dollars()` helper hardcoding `$12.34`.
 */
export interface SettlementMessage {
  key:
    | "cancellation_settlement_unpaid"
    | "cancellation_settlement_full"
    | "cancellation_settlement_partial"
    | "cancellation_settlement_none";
  params?: Record<string, string | number>;
  money?: Record<string, number>;
}

/**
 * Tells the owner a renter cancelled, and what the policy did about the money.
 *
 * Separate from `notifyBookingCancelled`, which says only that it happened. An owner whose booking
 * is cancelled 30 hours before the start keeps part of the price and is being asked to decide about
 * the rest — "X cancelled" alone leaves them to work that out from a balance statement later.
 */
export async function notifyCancellationSettlement(
  ownerId: string,
  itemTitle: string,
  bookingId: string,
  settlement: SettlementMessage
): Promise<void> {
  if (!ownerId) return;
  await notificationService.send({
    userId: ownerId,
    type: "booking_cancelled_refund",
    i18n: {
      key: settlement.key,
      params: { ...(settlement.params ?? {}), itemTitle },
      money: settlement.money,
    },
    data: { bookingId, screen: "booking_detail" },
  });
}

/**
 * Reminds the renter to photograph the item before giving it back.
 *
 * Section 9 asks for this "about 30 minutes before scheduled return", and the reason is evidential
 * rather than cosmetic: the return photos are half of what decides a damage claim, and the moment
 * they are worth taking is the one moment nobody is thinking about them. `screen` points at the
 * booking so the app can open straight into the camera, which is the rest of that requirement.
 *
 * Photography is "strongly encouraged, but not mandatory at launch" (section 9), so this is a
 * prompt and never a block — nothing downstream refuses a return that has no photos.
 */
export async function notifyReturnPhotoReminder(
  renterId: string,
  itemTitle: string,
  bookingId: string
): Promise<void> {
  if (!renterId) return;
  await notificationService.send({
    userId: renterId,
    type: "return_photo_reminder",
    i18n: { key: "return_photo_reminder", params: { itemTitle } },
    data: { bookingId, screen: "booking_detail" },
  });
}

/**
 * Tells the owner a refund is waiting on their decision.
 *
 * The amount is in the body on purpose: this is a request to give money back, and a notification
 * that does not say how much is one the owner has to open the app to understand. It arrives as
 * **cents**, not as a label, so that a French owner reads `120,00 $` and an English one `$120.00`
 * from the same call.
 */
export async function notifyRefundRequested(
  ownerId: string,
  renterName: string,
  itemTitle: string,
  bookingId: string,
  requestId: string,
  amountCents: number
): Promise<void> {
  if (!ownerId) return;
  await notificationService.send({
    userId: ownerId,
    type: "refund_requested",
    i18n: {
      key: "refund_requested",
      params: { renterName, itemTitle },
      money: { amount: amountCents },
    },
    data: { bookingId, requestId, screen: "booking_detail" },
  });
}

/** Tells the renter the owner agreed, and to how much — which may be less than they asked for. */
export async function notifyRefundApproved(
  renterId: string,
  itemTitle: string,
  bookingId: string,
  requestId: string,
  amountCents: number,
  partial: boolean
): Promise<void> {
  if (!renterId) return;
  await notificationService.send({
    userId: renterId,
    type: "refund_approved",
    i18n: {
      key: partial ? "refund_approved_partial" : "refund_approved_full",
      params: { itemTitle },
      money: { amount: amountCents },
    },
    data: { bookingId, requestId, screen: "booking_detail" },
  });
}

/**
 * Tells the renter the owner said no.
 *
 * The owner's note is included when they left one. A decline with no reason is the message most
 * likely to become a support ticket, and the specification gives the renter no appeal path — so the
 * least this can do is pass on what the owner actually said.
 */
export async function notifyRefundDeclined(
  renterId: string,
  itemTitle: string,
  bookingId: string,
  requestId: string,
  note?: string
): Promise<void> {
  if (!renterId) return;
  await notificationService.send({
    userId: renterId,
    type: "refund_declined",
    i18n: {
      key: note ? "refund_declined_with_note" : "refund_declined",
      params: note ? { itemTitle, note } : { itemTitle },
    },
    data: { bookingId, requestId, screen: "booking_detail" },
  });
}
