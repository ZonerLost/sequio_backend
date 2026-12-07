import mongoose, { Document, Schema } from "mongoose";

import { LEGAL_DOCUMENT_SLUGS, LegalDocumentSlug } from "./legal-document.model";

/**
 * Who accepted which version of what, and when — section 6.4, rule 4.
 *
 * > *"Each time someone ticks (account creation, publishing or booking), save: who, which
 * > document, which version (example: Terms v1.2), which language, and the date and time."*
 * >
 * > *"Why: if there is a dispute, we must be able to prove what the person accepted, and when."*
 *
 * That last line is the design brief. Everything here exists to answer one question months later:
 * *what exactly did this person agree to on that day?* So:
 *
 * - **Append-only.** A second acceptance of the same version in a different context is a new row,
 *   not an update. Their example — Julie accepts v1.2 in March and v1.3 in June — has to read as
 *   two facts, and so does accepting the same version at signup and again when publishing.
 * - **The version is stored, not referenced by "current".** A row saying "accepted the terms"
 *   proves nothing once the terms have changed twice.
 * - **The language is stored**, because what the person actually read was one of two translations
 *   and they are not the same text.
 */
export const ACCEPTANCE_CONTEXTS = ["signup", "publish_listing", "booking", "reaccept"] as const;
export type AcceptanceContext = (typeof ACCEPTANCE_CONTEXTS)[number];

export interface ILegalAcceptance extends Document {
  _id: mongoose.Types.ObjectId;
  user: mongoose.Types.ObjectId;
  slug: LegalDocumentSlug;
  version: string;
  /** Which translation they were shown. `fr` or `en`. */
  language: string;
  /** Where the tick happened. Their rule 4 names the first three; `reaccept` is rule 5. */
  context: AcceptanceContext;
  /** The booking or listing it was ticked for, when there was one. */
  subject?: mongoose.Types.ObjectId;
  acceptedAt: Date;
}

const LegalAcceptanceSchema = new Schema<ILegalAcceptance>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    slug: { type: String, enum: LEGAL_DOCUMENT_SLUGS, required: true },
    version: { type: String, required: true },
    language: { type: String, required: true },
    context: { type: String, enum: ACCEPTANCE_CONTEXTS, required: true },
    subject: { type: Schema.Types.ObjectId },
    acceptedAt: { type: Date, default: Date.now },
  },
  { timestamps: false }
);

/** "Has this person accepted the current version?" — the question asked on every gated action. */
LegalAcceptanceSchema.index({ user: 1, slug: 1, version: 1 });
/** One person's full history, newest first, for a dispute. */
LegalAcceptanceSchema.index({ user: 1, acceptedAt: -1 });

export const LegalAcceptanceModel = mongoose.model<ILegalAcceptance>(
  "LegalAcceptance",
  LegalAcceptanceSchema
);
