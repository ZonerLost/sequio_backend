import Joi from "joi";

import { REPORT_REASONS } from "../models/user-report.model";

/**
 * The body of a report on a listing, a message or a review (section 7.6).
 *
 * Deliberately the same shape as `reportUserSchema`, which reports a profile, so the four buttons
 * send identical bodies and the app needs one form rather than four. `conversationId` is accepted
 * but almost never needed — a message report fills it in from the message itself.
 */
export const reportTargetSchema = Joi.object({
  reason: Joi.string()
    .valid(...REPORT_REASONS)
    .required()
    .messages({
      "any.only": `Reason must be one of: ${REPORT_REASONS.join(", ")}`,
      "any.required": "A reason is required",
    }),
  description: Joi.string().max(500).optional(),
  conversationId: Joi.string().optional(),
});
