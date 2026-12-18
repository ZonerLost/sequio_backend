import { NextFunction, Request, Response } from "express";

import { sendCreated, sendSuccess } from "../helpers/response.helper";
import { legalService } from "../services/legal.service";
import { LegalDocumentSlug } from "../models/legal-document.model";

export class LegalController {
  /** The current version of every document — a footer or a settings screen. */
  async list(req: Request, res: Response, next: NextFunction) {
    try {
      // Read exactly as `read()` does, so the list and the document cannot disagree about which
      // translation a member is being shown.
      const docs = await legalService.currentAll(
        (req.query.lang as string) ?? (req.headers["accept-language"] as string)
      );
      sendSuccess(res, "Legal documents retrieved", docs);
    } catch (err) { next(err); }
  }

  /**
   * One document's current text. Public, and French unless English is asked for — section 6.5
   * says French first with English as an option, which is the reverse of the rest of this API.
   */
  async read(req: Request, res: Response, next: NextFunction) {
    try {
      const doc = await legalService.read(
        req.params.slug as LegalDocumentSlug,
        (req.query.lang as string) ?? (req.headers["accept-language"] as string)
      );
      sendSuccess(res, "Legal document retrieved", doc);
    } catch (err) { next(err); }
  }

  /** What the caller still has to accept. Drives the prompt at every setting of the switch. */
  async pending(req: Request, res: Response, next: NextFunction) {
    try {
      const pending = await legalService.pendingFor(req.user!.userId);
      sendSuccess(res, "Pending acceptances retrieved", pending);
    } catch (err) { next(err); }
  }

  /** Records a tick. The version comes from the server, never from the client. */
  async accept(req: Request, res: Response, next: NextFunction) {
    try {
      const acceptance = await legalService.accept(
        req.user!.userId,
        req.body.slug as LegalDocumentSlug,
        {
          language: req.body.language,
          context: req.body.context,
          subject: req.body.subject,
        }
      );
      sendCreated(res, "Acceptance recorded", acceptance);
    } catch (err) { next(err); }
  }

  /** The caller's own history — what they agreed to and when. */
  async myAcceptances(req: Request, res: Response, next: NextFunction) {
    try {
      const { acceptances, pagination } = await legalService.acceptancesFor(req.user!.userId);
      sendSuccess(res, "Acceptances retrieved", acceptances, 200, pagination);
    } catch (err) { next(err); }
  }

  // ── administration ────────────────────────────────────────────────────────────────────────

  /** Publishes a new version. This is the answer to their "can we do it ourselves" question. */
  async publish(req: Request, res: Response, next: NextFunction) {
    try {
      const doc = await legalService.publishVersion(
        req.params.slug as LegalDocumentSlug,
        req.user!.userId,
        {
          version: req.body.version,
          title: req.body.title,
          content: req.body.content,
          changeNote: req.body.changeNote,
        }
      );
      sendCreated(res, "Version published", doc);
    } catch (err) { next(err); }
  }

  async versions(req: Request, res: Response, next: NextFunction) {
    try {
      const versions = await legalService.versions(req.params.slug as LegalDocumentSlug);
      sendSuccess(res, "Versions retrieved", versions);
    } catch (err) { next(err); }
  }

  /** One member's acceptance history, for a dispute. */
  async acceptancesForUser(req: Request, res: Response, next: NextFunction) {
    try {
      const { page, limit } = req.query;
      const { acceptances, pagination } = await legalService.acceptancesFor(
        String(req.params.id),
        page ? Number(page) : 1,
        limit ? Number(limit) : 50
      );
      sendSuccess(res, "Acceptances retrieved", acceptances, 200, pagination);
    } catch (err) { next(err); }
  }
}
