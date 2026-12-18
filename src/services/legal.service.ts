/**
 * Legal documents, their versions, and who accepted what — section 6.4.
 *
 * ### The switch, and why there has to be one
 *
 * `TERMS_ENFORCEMENT` is `off` | `new_accounts` | `all`, exactly like `AGE_VERIFICATION`, and for
 * exactly the same reason: **the deployed Flutter app has no acceptance checkbox.** Requiring
 * acceptance today would 400 every sign-up and refuse every listing from every copy of the app
 * that is currently installed. That is not a strict policy, it is an outage.
 *
 * | | A new account | An existing account that has not accepted |
 * |---|---|---|
 * | `off` **(default)** | may proceed without accepting | prompted, never refused |
 * | `new_accounts` | **must** accept | prompted, never refused |
 * | `all` | **must** accept | **refused** publishing and booking until they do |
 *
 * Move to `new_accounts` when the app ships the checkbox; to `all` when the client has decided
 * what to do about the accounts that predate the requirement. `pendingFor()` drives the prompt at
 * every setting, so the app can show it long before anything is enforced.
 *
 * ### What is deliberately not enforced, ever
 *
 * **Signing in.** Locking somebody out of their own account over a document they have not been
 * shown yet is the same mistake as gating login on a date of birth. Their rule 5 says a user
 * "must accept the new version" — that gate belongs on publishing and booking, which is where
 * `requireAccepted` is called.
 */
import mongoose from "mongoose";

import { AppError } from "../middleware/error.middleware";
import { HTTP_STATUS } from "../config/constants";
import { ENV } from "../config/env";
import { resolveLanguage, type Language } from "../i18n";
import {
  LegalDocumentModel,
  LegalDocumentSlug,
  LEGAL_DOCUMENT_SLUGS,
} from "../models/legal-document.model";
import {
  AcceptanceContext,
  LegalAcceptanceModel,
} from "../models/legal-acceptance.model";
import { UserModel } from "../models/user.model";
import { buildPagination } from "../helpers/pagination.helper";

/**
 * The documents a member has to accept to use the platform.
 *
 * Only the Terms of Use gates anything. The others are published and readable, and the client has
 * never said a renter must tick the privacy policy to book — inventing a second mandatory tick
 * would be us adding friction they did not ask for.
 */
export const GATING_SLUGS: LegalDocumentSlug[] = ["terms_of_use"];

export type TermsEnforcement = "off" | "new_accounts" | "all";

export const termsEnforcement = (): TermsEnforcement =>
  (ENV.TERMS_ENFORCEMENT as TermsEnforcement) ?? "off";

export interface PendingDocument {
  slug: LegalDocumentSlug;
  version: string;
  title: string;
  /** True when they have never accepted any version, false when they accepted an older one. */
  firstTime: boolean;
}

export class LegalService {
  /** The current version of one document, or null if nothing has been published yet. */
  async current(slug: LegalDocumentSlug) {
    return LegalDocumentModel.findOne({ slug }).sort({ publishedAt: -1 }).lean();
  }

  /** The current version of every document, for a settings screen or a footer. */
  /**
   * The list of published documents — **titles, not bodies, and one language.**
   *
   * It used to return each raw document, which meant `GET /legal` shipped the full text of all five
   * in **both** languages: about 100 KB of legal prose to render a screen that shows five rows. It
   * also left `title` and `content` as `{ fr, en }` while `GET /legal/:slug` resolves them to
   * strings, so a client had to handle two shapes for one concept and pick a language differently in
   * each place.
   *
   * Changed on 2026-12-18, the day the documents were first published and therefore the last moment
   * it could be changed cheaply: nothing consumed it yet. `content` is dropped entirely — a list does
   * not need it, and anything that wants the text reads the document.
   *
   * Language resolves exactly as `read()` does, French first (section 6.5), so the two endpoints
   * cannot disagree about which translation a member is being shown.
   */
  async currentAll(language?: string) {
    const docs = await Promise.all(LEGAL_DOCUMENT_SLUGS.map((slug) => this.current(slug)));
    const lang: Language = language ? resolveLanguage(language) : "fr";

    return docs.filter(Boolean).map((doc) => ({
      slug: doc!.slug,
      version: doc!.version,
      title: lang === "en" ? doc!.title.en ?? doc!.title.fr : doc!.title.fr,
      /** Which translation the title above actually is — never assume it is the one asked for. */
      language: lang === "en" && doc!.title.en ? "en" : "fr",
      /** So a client can show "updated 10 December" without fetching five documents. */
      publishedAt: doc!.publishedAt,
    }));
  }

  /**
   * One document, rendered in the reader's language.
   *
   * Section 6.5: French first, English as an option. So a request with no preference gets French,
   * which is the reverse of everything else in this API and is deliberate — these are Quebec legal
   * documents and the French is the one that was written rather than translated.
   */
  async read(slug: LegalDocumentSlug, language?: string) {
    const doc = await this.current(slug);
    if (!doc) throw new AppError("That document has not been published yet", HTTP_STATUS.NOT_FOUND);

    const lang: Language = language ? resolveLanguage(language) : "fr";
    const content = lang === "en" ? doc.content.en ?? doc.content.fr : doc.content.fr;
    const title = lang === "en" ? doc.title.en ?? doc.title.fr : doc.title.fr;
    // Says which translation was actually served, because `en` falls back to `fr` when a version
    // was published in French alone — and an acceptance has to record what the person read.
    const servedLanguage = lang === "en" && doc.content.en ? "en" : "fr";

    return { slug: doc.slug, version: doc.version, language: servedLanguage, title, content };
  }

  /**
   * What this person still has to accept.
   *
   * Drives the prompt at every setting of the switch, including `off` — the app can show "please
   * review the updated terms" long before anything is refused, which is how a platform moves
   * everyone on to a new version without an outage.
   */
  async pendingFor(userId: string): Promise<PendingDocument[]> {
    const pending: PendingDocument[] = [];

    for (const slug of GATING_SLUGS) {
      const doc = await this.current(slug);
      if (!doc) continue;

      const accepted = await LegalAcceptanceModel.exists({
        user: userId,
        slug,
        version: doc.version,
      });
      if (accepted) continue;

      const everAccepted = await LegalAcceptanceModel.exists({ user: userId, slug });
      pending.push({
        slug: doc.slug,
        version: doc.version,
        title: doc.title.fr,
        firstTime: !everAccepted,
      });
    }

    return pending;
  }

  /**
   * Records a tick. Rule 4: who, which document, which version, which language, when.
   *
   * **The version is resolved here, not taken from the client.** A client that sent its own
   * version string could record an acceptance of something the person never saw — which is the
   * one thing this collection exists to make impossible.
   */
  async accept(
    userId: string,
    slug: LegalDocumentSlug,
    input: { language?: string; context: AcceptanceContext; subject?: string }
  ) {
    const doc = await this.current(slug);
    if (!doc) throw new AppError("That document has not been published yet", HTTP_STATUS.NOT_FOUND);

    return LegalAcceptanceModel.create({
      user: userId,
      slug,
      version: doc.version,
      language: input.language ? resolveLanguage(input.language) : "fr",
      context: input.context,
      ...(input.subject && mongoose.Types.ObjectId.isValid(input.subject)
        ? { subject: input.subject }
        : {}),
    });
  }

  /**
   * The gate, called before publishing a listing and before booking.
   *
   * Refuses nobody while `TERMS_ENFORCEMENT=off`, which is the default and the live setting.
   */
  async requireAccepted(userId: string): Promise<void> {
    const mode = termsEnforcement();
    if (mode === "off") return;

    const pending = await this.pendingFor(userId);
    if (!pending.length) return;

    if (mode === "new_accounts") {
      /**
       * Only accounts created since the requirement existed are held to it. An older account is
       * prompted through `pendingFor` and never refused — the same grandfathering the 18+ check
       * uses, and for the same reason: nobody asked them at the time.
       */
      const user = await UserModel.findById(userId).select("createdAt").lean();
      const createdAt = (user as { createdAt?: Date } | null)?.createdAt;
      const since = ENV.TERMS_ENFORCED_FROM ? new Date(ENV.TERMS_ENFORCED_FROM) : null;
      if (!createdAt || !since || createdAt < since) return;
    }

    throw new AppError(
      `Please accept the updated ${pending.map((p) => p.title).join(" and ")} to continue`,
      HTTP_STATUS.FORBIDDEN,
      { pendingDocuments: pending }
    );
  }

  // ── administration ────────────────────────────────────────────────────────────────────────

  /**
   * Publishes a new version. Rule 5: the number goes up and everyone has to accept it again.
   *
   * **Nothing is overwritten.** The previous version keeps its text exactly as the people who
   * accepted it saw it; "current" is simply the newest by publication date. Re-using a version
   * string is refused by a unique index rather than silently replacing the old text.
   */
  async publishVersion(
    slug: LegalDocumentSlug,
    adminId: string,
    input: {
      version: string;
      title: { fr: string; en?: string };
      content: { fr: string; en?: string };
      changeNote?: string;
    }
  ) {
    try {
      return await LegalDocumentModel.create({
        slug,
        version: input.version,
        title: input.title,
        content: input.content,
        changeNote: input.changeNote,
        publishedBy: adminId,
        publishedAt: new Date(),
      });
    } catch (err) {
      if ((err as { code?: number }).code === 11000) {
        throw new AppError(
          `Version ${input.version} of this document already exists. Publish a new version number — an existing one is never rewritten, because people have accepted it.`,
          HTTP_STATUS.CONFLICT
        );
      }
      throw err;
    }
  }

  /** Every version of one document, newest first. Rule 6. */
  async versions(slug: LegalDocumentSlug) {
    return LegalDocumentModel.find({ slug })
      .select("-content")
      .populate("publishedBy", "firstName lastName email")
      .sort({ publishedAt: -1 })
      .lean();
  }

  /** One person's acceptance history — what they agreed to, and when. */
  async acceptancesFor(userId: string, page = 1, limit = 50) {
    const [acceptances, total] = await Promise.all([
      LegalAcceptanceModel.find({ user: userId })
        .sort({ acceptedAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      LegalAcceptanceModel.countDocuments({ user: userId }),
    ]);
    return { acceptances, pagination: buildPagination(total, page, limit) };
  }
}

export const legalService = new LegalService();
