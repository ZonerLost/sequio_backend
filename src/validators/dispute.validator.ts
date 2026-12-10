import Joi from "joi";

export const DISPUTE_STATUSES = [
  "open",
  "under_review",
  "resolved_for_renter",
  "resolved_for_owner",
  "resolved_mutually",
  "closed",
] as const;

export const createDisputeSchema = Joi.object({
  bookingId: Joi.string().required(),
  reason: Joi.string()
    .valid(
      "item_damaged",
      "item_not_returned",
      "item_not_as_described",
      "late_return",
      "no_show",
      "payment_issue",
      "other"
    )
    .required(),
  description: Joi.string().min(20).max(2000).required(),
});

export const resolveDisputeSchema = Joi.object({
  status: Joi.string()
    .valid("resolved_for_renter", "resolved_for_owner", "resolved_mutually", "closed")
    .required(),
  adminNote: Joi.string().max(2000).optional(),
});

export const disputeQuerySchema = Joi.object({
  status: Joi.string()
    .valid(...DISPUTE_STATUSES)
    .optional(),
  // Which side of the dispute: raised by me, raised against me, or both (the default).
  role: Joi.string().valid("reporter", "against", "all").default("all"),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(50).default(10),
});

// PUT /disputes/admin/:id/status had no validator: any string was written straight onto the
// document, and one typo hid the dispute from every admin status filter with no error anywhere.
export const updateDisputeStatusSchema = Joi.object({
  status: Joi.string()
    .valid(...DISPUTE_STATUSES)
    .required(),
});

// -- Section 4: claims --------------------------------------------------------------------------

/**
 * Opening a claim. `stage` and `reason` are both validated here for shape, and their **combination**
 * is checked in the service against `REASONS_BY_STAGE` - a Joi `when` could express it, but the
 * table belongs next to the stages it describes rather than duplicated in two files that would
 * then have to be kept in step.
 */
export const openClaimSchema = Joi.object({
  stage: Joi.string().valid("at_pickup", "during_rental", "after_return").required(),
  reason: Joi.string()
    .valid(
      "not_handed_over",
      "item_not_as_described",
      "stopped_working",
      "item_damaged",
      "item_not_returned",
      "late_return"
    )
    .required(),
  description: Joi.string().trim().min(10).max(2000).required().messages({
    "string.min": "Describe what happened - ten characters is not something anybody can act on.",
  }),
  /**
   * Cents, and only meaningful on a damage claim. Required-ness is enforced in the service, where
   * the deposit is loaded and the cap is known: a Joi rule could demand the field but could not
   * check it against the hold, and two half-checks in two places is how a cap gets bypassed.
   */
  amountClaimedCents: Joi.number().integer().min(1).optional(),
});

/** The other party's single reply. */
export const respondToClaimSchema = Joi.object({
  text: Joi.string().trim().min(10).max(2000).required().messages({
    "string.min": "Give your side of it - this is what Atussa will read before deciding.",
  }),
});

/**
 * The administrator's ruling. `note` is required and has a floor, because this moves somebody's
 * money and has to be defensible months later - the same reasoning as the account-action notes.
 */
export const decideClaimSchema = Joi.object({
  refundCents: Joi.number().integer().min(0).optional(),
  depositCapturedCents: Joi.number().integer().min(0).optional(),
  inFavourOf: Joi.string().valid("renter", "owner", "split").required(),
  note: Joi.string().trim().min(10).max(2000).required(),
});

/** The admin queue's filters. */
export const claimQuerySchema = Joi.object({
  stage: Joi.string().valid("at_pickup", "during_rental", "after_return").optional(),
  status: Joi.string()
    .valid("open", "under_review", "resolved_for_renter", "resolved_for_owner", "resolved_mutually", "closed")
    .optional(),
});
