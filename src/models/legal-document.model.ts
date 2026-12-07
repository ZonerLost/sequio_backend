import mongoose, { Document, Schema } from "mongoose";

/**
 * The legal documents and every version of them — section 6.4 of the November 23–24 brief.
 *
 * **Their question first, because this answers it:** *"can we update the legal documents
 * ourselves (for example from an admin page), without you and without a new app version?"* Yes —
 * that is what this collection is for. A new version is a database write that takes effect on the
 * next request, the same pattern as the catalogue dictionary.
 *
 * Their rule 6: *"Keep every old version, so we can show what a person accepted on a given
 * date."* So a version is **never edited and never deleted**. Publishing a correction publishes
 * `1.3`; the text of `1.2` has to stay exactly as the people who accepted it saw it, or the
 * acceptance record proves nothing.
 */
export const LEGAL_DOCUMENT_SLUGS = [
  "terms_of_use",
  "privacy_policy",
  "rental_policy",
  "claims_policy",
  "learn_more",
] as const;
export type LegalDocumentSlug = (typeof LEGAL_DOCUMENT_SLUGS)[number];

export interface ILegalDocument extends Document {
  _id: mongoose.Types.ObjectId;
  slug: LegalDocumentSlug;
  /** Their own example is "Terms v1.2", so a string rather than a number. Ordered by `publishedAt`. */
  version: string;
  /**
   * Both languages in one version, because they are one document.
   *
   * Section 6.5: *"Legal texts show in French first. English is available as an option."* French
   * is therefore required and English is not — a version may ship in French alone, which is the
   * likely case given they are writing these in French.
   */
  content: { fr: string; en?: string };
  title: { fr: string; en?: string };
  publishedAt: Date;
  publishedBy: mongoose.Types.ObjectId;
  /** What changed, for the administrator reading the version list later. */
  changeNote?: string;
}

const LegalDocumentSchema = new Schema<ILegalDocument>(
  {
    slug: { type: String, enum: LEGAL_DOCUMENT_SLUGS, required: true },
    version: { type: String, required: true, trim: true },
    content: {
      fr: { type: String, required: true },
      en: { type: String },
    },
    title: {
      fr: { type: String, required: true },
      en: { type: String },
    },
    publishedAt: { type: Date, default: Date.now },
    publishedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    changeNote: { type: String, maxlength: 1000 },
  },
  { timestamps: false }
);

/** One version string per document, so republishing "1.2" with different text is impossible. */
LegalDocumentSchema.index({ slug: 1, version: 1 }, { unique: true });
/** "What is current" is the newest by publication date, which this answers in one hop. */
LegalDocumentSchema.index({ slug: 1, publishedAt: -1 });

export const LegalDocumentModel = mongoose.model<ILegalDocument>(
  "LegalDocument",
  LegalDocumentSchema
);
