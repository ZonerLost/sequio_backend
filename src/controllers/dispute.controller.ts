import { Request, Response, NextFunction } from "express";
import { DisputeService } from "../services/dispute.service";
import { sendSuccess, sendCreated } from "../helpers/response.helper";
import { claimService } from "../services/claim.service";

const disputeService = new DisputeService();

export class DisputeController {
  // ── User endpoints ──────────────────────────────────────


  // -- Section 4: claims ------------------------------------------------------------------------

  async openClaim(req: Request, res: Response, next: NextFunction) {
    try {
      const claim = await claimService.open(String(req.params.bookingId), req.user!.userId, {
        stage: req.body.stage,
        reason: req.body.reason,
        description: req.body.description,
        amountClaimedCents: req.body.amountClaimedCents,
      });
      sendCreated(res, "Claim raised", claim);
    } catch (err) { next(err); }
  }

  async respondToClaim(req: Request, res: Response, next: NextFunction) {
    try {
      const answered = await claimService.respond(
        String(req.params.id),
        req.user!.userId,
        req.body.text
      );
      sendSuccess(res, "Answer recorded", answered);
    } catch (err) { next(err); }
  }

  async getMyClaims(req: Request, res: Response, next: NextFunction) {
    try {
      sendSuccess(res, "Claims retrieved", await claimService.listMine(req.user!.userId));
    } catch (err) { next(err); }
  }

  async getClaimsAdmin(req: Request, res: Response, next: NextFunction) {
    try {
      const rows = await claimService.listForAdmin({
        stage: req.query.stage as never,
        status: req.query.status as string | undefined,
      });
      sendSuccess(res, "Claims retrieved", rows);
    } catch (err) { next(err); }
  }

  async decideClaim(req: Request, res: Response, next: NextFunction) {
    try {
      const decided = await claimService.decide(String(req.params.id), req.user!.userId, {
        refundCents: req.body.refundCents,
        depositCapturedCents: req.body.depositCapturedCents,
        inFavourOf: req.body.inFavourOf,
        note: req.body.note,
      });
      sendSuccess(res, "Claim decided", decided);
    } catch (err) { next(err); }
  }

  async createDispute(req: Request, res: Response, next: NextFunction) {
    try {
      const dispute = await disputeService.createDispute(req.user!.userId, req.body);
      sendCreated(res, "Dispute submitted successfully", dispute);
    } catch (err) { next(err); }
  }

  async getMyDisputes(req: Request, res: Response, next: NextFunction) {
    try {
      // status was validated and then silently dropped here, so every filter tab showed the
      // same unfiltered list.
      const { status, role, page, limit } = req.query;
      const result = await disputeService.getMyDisputes(req.user!.userId, {
        status: status as string | undefined,
        role: (role as "reporter" | "against" | "all") || "all",
        page: Number(page) || 1,
        limit: Number(limit) || 10,
      });
      sendSuccess(res, "Disputes retrieved", result.disputes, 200, result.pagination);
    } catch (err) { next(err); }
  }

  async getDisputeById(req: Request, res: Response, next: NextFunction) {
    try {
      const dispute = await disputeService.getDisputeById(
        String(req.params.id),
        req.user!.userId
      );
      sendSuccess(res, "Dispute retrieved", dispute);
    } catch (err) { next(err); }
  }

  async uploadEvidence(req: Request, res: Response, next: NextFunction) {
    try {
      if (!req.files || !Array.isArray(req.files) || req.files.length === 0) {
        res.status(400).json({ success: false, message: "No files uploaded" });
        return;
      }
      const dispute = await disputeService.uploadEvidence(
        String(req.params.id),
        req.user!.userId,
        req.files
      );
      sendSuccess(res, "Evidence uploaded", dispute);
    } catch (err) { next(err); }
  }

  async cancelDispute(req: Request, res: Response, next: NextFunction) {
    try {
      const dispute = await disputeService.cancelDispute(
        String(req.params.id),
        req.user!.userId
      );
      sendSuccess(res, "Dispute cancelled", dispute);
    } catch (err) { next(err); }
  }

  // ── Admin endpoints ─────────────────────────────────────

  async getAllDisputes(req: Request, res: Response, next: NextFunction) {
    try {
      const { status, page, limit } = req.query;
      const result = await disputeService.getAllDisputes(
        status as string,
        Number(page) || 1,
        Number(limit) || 10
      );
      sendSuccess(res, "Disputes retrieved", result.disputes, 200, result.pagination);
    } catch (err) { next(err); }
  }

  async getDisputeByIdAdmin(req: Request, res: Response, next: NextFunction) {
    try {
      const dispute = await disputeService.getDisputeByIdAdmin(String(req.params.id));
      sendSuccess(res, "Dispute retrieved", dispute);
    } catch (err) { next(err); }
  }

  async resolveDispute(req: Request, res: Response, next: NextFunction) {
    try {
      const dispute = await disputeService.resolveDispute(
        String(req.params.id),
        req.user!.userId,
        req.body
      );
      sendSuccess(res, "Dispute resolved", dispute);
    } catch (err) { next(err); }
  }

  async updateDisputeStatus(req: Request, res: Response, next: NextFunction) {
    try {
      const dispute = await disputeService.updateDisputeStatus(
        String(req.params.id),
        req.body.status
      );
      sendSuccess(res, "Dispute status updated", dispute);
    } catch (err) { next(err); }
  }
}