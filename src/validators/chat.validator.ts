import Joi from "joi";

export const startConversationSchema = Joi.object({
  participantId: Joi.string().required(),
  itemId: Joi.string().optional(),
  message: Joi.string().min(1).max(2000).required(),
});

/**
 * `itemId` and `bookingId` are optional context: *this message is about that listing*. Without them
 * the app had to prefix the text with a `__ZIP_ITEM_REF__` marker, which every other reader then
 * displayed raw (their #8).
 *
 * A field with no Joi key is silently stripped (DO-NOT #2's other half), so both have to be named
 * here before the service can ever see them.
 */
export const sendMessageSchema = Joi.object({
  content: Joi.string().min(1).max(2000).required(),
  itemId: Joi.string().hex().length(24).optional(),
  bookingId: Joi.string().hex().length(24).optional(),
});

// Caption on an image message: optional, and an empty string is a normal "no caption".
export const sendImageMessageSchema = Joi.object({
  caption: Joi.string().max(2000).allow("").optional(),
  // The same context on an image, so a photo of a drill can say which drill.
  itemId: Joi.string().hex().length(24).optional(),
  bookingId: Joi.string().hex().length(24).optional(),
});

export const messageQuerySchema = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(50).default(30),
});
