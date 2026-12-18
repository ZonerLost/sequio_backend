import mongoose, { Schema, Document } from "mongoose";

/** A message is text, or an image with an optional caption carried in `content`. */
export type MessageType = "text" | "image";

export interface IMessage extends Document {
  _id: mongoose.Types.ObjectId;
  conversation: mongoose.Types.ObjectId;
  sender: mongoose.Types.ObjectId;
  content: string;
  type: MessageType;
  imageUrl?: string;
  /**
   * **What this message is about**, when it is about one particular listing or rental.
   *
   * A conversation already carries an `item`, and that is not enough: a conversation is created once
   * per pair of people and keeps its first item, while the same two people go on to talk about
   * several. With nowhere to put it, the app encoded the context **into the message text**:
   *
   * ```
   * __ZIP_ITEM_REF__{"itemId":"...","itemTitle":"..."}__END_ZIP_ITEM_REF__Hi, is the drill free?
   * ```
   *
   * Stored verbatim, so `lastMessage.content` carried the markup and any other reader --- the admin
   * panel, an email digest, a second client --- showed it raw. Reported by the app team on
   * 2026-12-17 as their #8.
   *
   * Both are optional and neither is validated against the sender's relationship to them: a message
   * is a person talking, and refusing one because the listing was since deleted would lose the
   * conversation to protect a label. They are populated on read like the conversation's own `item`.
   */
  item?: mongoose.Types.ObjectId;
  booking?: mongoose.Types.ObjectId;
  isRead: boolean;
  deliveredAt?: Date;
  readAt?: Date;
  deletedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface IConversation extends Document {
  _id: mongoose.Types.ObjectId;
  participants: mongoose.Types.ObjectId[];
  item?: mongoose.Types.ObjectId;
  lastMessage?: {
    content: string;
    sender: mongoose.Types.ObjectId;
    createdAt: Date;
    type?: MessageType;
  };
  unreadCount: Map<string, number>;
  archivedBy: mongoose.Types.ObjectId[];
  createdAt: Date;
  updatedAt: Date;
}

const MessageSchema = new Schema<IMessage>(
  {
    conversation: { type: Schema.Types.ObjectId, ref: "Conversation", required: true },
    sender: { type: Schema.Types.ObjectId, ref: "User", required: true },
    // An image message may have no caption at all, so content is required for text only.
    content: {
      type: String,
      required: function (this: IMessage) {
        return this.type !== "image";
      },
      trim: true,
      maxlength: 2000,
    },
    type: { type: String, enum: ["text", "image"], default: "text" },
    imageUrl: { type: String },
    // Section 8 of the app team's QA. No default on either: absent means "this message is not about
    // a particular thing", which is true of every message written before this.
    item: { type: Schema.Types.ObjectId, ref: "Item" },
    booking: { type: Schema.Types.ObjectId, ref: "Booking" },
    isRead: { type: Boolean, default: false },
    deliveredAt: { type: Date },
    readAt: { type: Date },
    deletedAt: { type: Date },
  },
  { timestamps: true }
);

MessageSchema.index({ conversation: 1, createdAt: -1 });
MessageSchema.index({ sender: 1 });
// receipt sweeps: unread / undelivered messages addressed to a participant
MessageSchema.index({ conversation: 1, sender: 1, readAt: 1 });
MessageSchema.index({ conversation: 1, sender: 1, deliveredAt: 1 });

const ConversationSchema = new Schema<IConversation>(
  {
    participants: [{ type: Schema.Types.ObjectId, ref: "User", required: true }],
    item: { type: Schema.Types.ObjectId, ref: "Item" },
    lastMessage: {
      content: String,
      sender: { type: Schema.Types.ObjectId, ref: "User" },
      createdAt: Date,
      // denormalised so a conversation list can render "photo" without fetching the message
      type: { type: String, enum: ["text", "image"] },
    },
    unreadCount: { type: Map, of: Number, default: {} },
    archivedBy: [{ type: Schema.Types.ObjectId, ref: "User" }],
  },
  { timestamps: true }
);

ConversationSchema.index({ participants: 1 });
ConversationSchema.index({ updatedAt: -1 });

export const MessageModel = mongoose.model<IMessage>("Message", MessageSchema);
export const ConversationModel = mongoose.model<IConversation>("Conversation", ConversationSchema);