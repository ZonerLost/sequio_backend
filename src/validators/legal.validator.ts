import Joi from "joi";

import { LEGAL_DOCUMENT_SLUGS } from "../models/legal-document.model";
import { ACCEPTANCE_CONTEXTS } from "../models/legal-acceptance.model";

/**
 * Recording a tick — section 6.4, rule 4.
 *
 * **No `version` key, deliberately.** The version is resolved server-side from what is currently
 * published; a client that could name its own would be able to record an acceptance of something
 * the person never saw, which is the one thing this whole feature exists to make impossible.
 */
export const acceptLegalSchema = Joi.object({
  slug: Joi.string()
    .valid(...LEGAL_DOCUMENT_SLUGS)
    .required(),
  /** Which translation they were shown. Defaults to French, per section 6.5. */
  language: Joi.string().valid("fr", "en").default("fr"),
  context: Joi.string()
    .valid(...ACCEPTANCE_CONTEXTS)
    .required()
    .messages({
      "any.only": `Context must be one of: ${ACCEPTANCE_CONTEXTS.join(", ")}`,
    }),
  /** The listing or booking it was ticked for, where there is one. */
  subject: Joi.string().optional(),
});

/**
 * Publishing a new version — rule 5, and the admin page their section 6.4 asks about.
 *
 * French is required and English is not: section 6.5 makes French the primary text, and these
 * documents are being written in French.
 */
export const publishLegalVersionSchema = Joi.object({
  version: Joi.string()
    .trim()
    .max(20)
    .pattern(/^[0-9]+\.[0-9]+(\.[0-9]+)?$/)
    .required()
    .messages({
      "string.pattern.base": 'Version must look like "1.2" or "1.2.1"',
    }),
  title: Joi.object({
    fr: Joi.string().trim().min(3).max(200).required(),
    en: Joi.string().trim().min(3).max(200).optional(),
  }).required(),
  content: Joi.object({
    fr: Joi.string().min(50).required().messages({
      "string.min": "The French text is required — section 6.5 makes it the primary version",
    }),
    en: Joi.string().min(50).optional(),
  }).required(),
  changeNote: Joi.string().trim().max(1000).optional(),
});
