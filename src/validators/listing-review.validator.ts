import Joi from "joi";
import {
  LISTING_REVIEW_REASONS,
  LISTING_REVIEW_STATUSES,
} from "../models/listing-review.model";

export const listingReviewQuerySchema = Joi.object({
  // No default here: the service owns it (`pending`), so "which status did the caller mean" stays
  // decidable. A Joi default would make an omitted status indistinguishable from an explicit one.
  status: Joi.string().valid(...LISTING_REVIEW_STATUSES).optional(),
  reason: Joi.string().valid(...LISTING_REVIEW_REASONS).optional(),
  page: Joi.number().integer().min(1).optional(),
  limit: Joi.number().integer().min(1).max(100).optional(),
});

/**
 * A decision needs a reviewable note, in every direction.
 *
 * The 10-character floor is the same one `AccountAction` uses, and for the same reason: it stops an
 * empty string without pretending a length check makes a note a good one. "An account closed with
 * no record is indefensible the moment the member disputes it" applies just as well to a listing
 * taken down — the owner will ask why, and `decisionNote` is the answer.
 */
export const decideListingReviewSchema = Joi.object({
  action: Joi.string().valid("approve", "refile", "remove").required(),
  note: Joi.string().trim().min(10).max(1000).required().messages({
    "string.min": "Say why in at least 10 characters — this is the record the owner will be shown.",
  }),
  /**
   * Required by the service when the action is `refile`, and checked there rather than here so the
   * error names the catalogue endpoint to pick from. Forbidden on the other two actions: an
   * `itemType` sent with `remove` means the caller meant something else.
   */
  itemType: Joi.string().trim().lowercase().when("action", {
    is: "refile",
    then: Joi.required(),
    otherwise: Joi.forbidden(),
  }),
});

export const queueListingSchema = Joi.object({
  itemId: Joi.string().trim().required(),
  note: Joi.string().trim().min(10).max(1000).required().messages({
    "string.min": "Say why in at least 10 characters — a reviewer needs to know what to look at.",
  }),
});
