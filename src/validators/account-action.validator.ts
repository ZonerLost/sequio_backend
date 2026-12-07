import Joi from "joi";

import { ACCOUNT_ACTION_REASONS } from "../models/account-action.model";

/**
 * Closing an account, or freezing its payouts — sections 7.4 and 7.5.
 *
 * **The note is required, and that is the requirement rather than a nicety.** §7.4: *"Staff decide
 * by hand, after talking with the member. Save the date and a note of that conversation."* Ten
 * characters is a low bar deliberately — it stops an empty string and a full stop without
 * pretending a length check makes a note a good one.
 */
export const enforcementSchema = Joi.object({
  reason: Joi.string()
    .valid(...ACCOUNT_ACTION_REASONS)
    .required()
    .messages({
      "any.only": `Reason must be one of: ${ACCOUNT_ACTION_REASONS.join(", ")}`,
      "any.required": "A reason is required",
    }),
  note: Joi.string().trim().min(10).max(2000).required().messages({
    "string.min": "Record what was discussed with the member — at least 10 characters",
    "any.required": "A note is required: record what was discussed with the member",
  }),
});

/** Reversing one. No reason list — the note carries it. */
export const enforcementReversalSchema = Joi.object({
  note: Joi.string().trim().min(10).max(2000).required().messages({
    "string.min": "Record why this is being reversed — at least 10 characters",
    "any.required": "A note is required: record why this is being reversed",
  }),
});
