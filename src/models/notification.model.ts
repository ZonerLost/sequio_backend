import mongoose, { Schema, Document } from "mongoose";

/**
 * Every notification type, as a runtime value.
 *
 * The union is derived from this array rather than written twice: the admin panel lists the types an
 * administrator can mute, and a hand-maintained second copy would drift the moment someone added a
 * type — leaving it unmutable, or offering one that no longer exists.
 */
export const NOTIFICATION_TYPES = [
  "booking_request",
  "booking_accepted",
  "booking_declined",
  "booking_cancelled",
  "booking_completed",
  "return_time_disputed",
  "owner_cancelled",
  "owner_strike",
  /** Phase 2d/2e. The admin panel builds its mute list from this array, so these appear there. */
  "booking_cancelled_refund",
  "refund_requested",
  "refund_approved",
  "refund_declined",
  /** Section 9: the photo prompt ~30 minutes before the scheduled return. */
  "return_photo_reminder",
  /**
   * Section 9's inspection window: the 12-hour and 22-hour nudges and the notice that it has
   * shut. Deliberately **not** `booking_completed` for the close — the booking is not complete,
   * and what marks a rental complete is still an open question with the client, so a type
   * saying it is would be a claim nothing in the code supports.
   */
  "inspection_reminder",
  "review_received",
  "message_received",
  "dispute_opened",
  "dispute_resolved",
  "payment_received",
  /**
   * A held card was captured 48 hours before the rental. Separate from `payment_received`, which is
   * a renter paying at booking time: here the money leaves on a schedule the renter cannot see,
   * days after they were last told it was only held.
   */
  "payment_captured",
  /**
   * Section 0: a deferred capture declined 48 hours before the rental, and the renter has 24 hours
   * to fix their card. Separate from `payment_received` because an owner may reasonably want to
   * hear about money arriving and not about somebody else's card failing — and the admin panel
   * builds its mute list from this array, so a shared type could not be muted independently.
   */
  "payment_failed",
  "item_added",
  "account_created",
  "identity_verified",
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export interface INotification extends Document {
  _id: mongoose.Types.ObjectId;
  user: mongoose.Types.ObjectId;
  type: NotificationType;
  title: string;
  body: string;
  data?: Record<string, string>;
  isRead: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const NotificationSchema = new Schema<INotification>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    type: { type: String, required: true },
    title: { type: String, required: true },
    body: { type: String, required: true },
    data: { type: Map, of: String },
    isRead: { type: Boolean, default: false },
  },
  { timestamps: true }
);

NotificationSchema.index({ user: 1, createdAt: -1 });
NotificationSchema.index({ user: 1, isRead: 1 });

export const NotificationModel = mongoose.model<INotification>(
  "Notification",
  NotificationSchema
);