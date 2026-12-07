import { Request, Response, NextFunction } from "express";
import { UserService } from "../services/user.service";
import { sendSuccess, sendCreated } from "../helpers/response.helper";
import { ReportReason } from "../models/user-report.model";
import { reportService } from "../services/report.service";
import { identityService } from "../services/identity.service";

const userService = new UserService();

export class UserController {
  async getProfile(req: Request, res: Response, next: NextFunction) {
    try {
      const user = await userService.getProfile(req.user!.userId);
      sendSuccess(res, "Profile retrieved", user);
    } catch (err) { next(err); }
  }

  async updateProfile(req: Request, res: Response, next: NextFunction) {
    try {
      const user = await userService.updateProfile(req.user!.userId, req.body);
      sendSuccess(res, "Profile updated", user);
    } catch (err) { next(err); }
  }

  async updateProfilePhoto(req: Request, res: Response, next: NextFunction) {
    try {
      if (!req.file) {
        res.status(400).json({ success: false, message: "No file uploaded" });
        return;
      }
      const user = await userService.updateProfilePhoto(
        req.user!.userId,
        req.file.buffer,
        req.file.mimetype
      );
      sendSuccess(res, "Profile photo updated", user);
    } catch (err) { next(err); }
  }

  async uploadIdentityDocument(req: Request, res: Response, next: NextFunction) {
    try {
      if (!req.file) {
        res.status(400).json({ success: false, message: "No file uploaded" });
        return;
      }
      const result = await userService.uploadIdentityDocument(
        req.user!.userId,
        req.file.buffer,
        req.file.mimetype
      );
      sendSuccess(res, result.message);
    } catch (err) { next(err); }
  }

  async getPresence(req: Request, res: Response, next: NextFunction) {
    try {
      const presence = await userService.getPresence(String(req.params.userId));
      sendSuccess(res, "Presence retrieved", presence);
    } catch (err) { next(err); }
  }

  async blockUser(req: Request, res: Response, next: NextFunction) {
    try {
      await userService.blockUser(req.user!.userId, String(req.params.userId));
      sendSuccess(res, "User blocked");
    } catch (err) { next(err); }
  }

  async unblockUser(req: Request, res: Response, next: NextFunction) {
    try {
      await userService.unblockUser(req.user!.userId, String(req.params.userId));
      sendSuccess(res, "User unblocked");
    } catch (err) { next(err); }
  }

  async getBlockedUsers(req: Request, res: Response, next: NextFunction) {
    try {
      const blocked = await userService.getBlockedUsers(req.user!.userId);
      sendSuccess(res, "Blocked users retrieved", blocked);
    } catch (err) { next(err); }
  }

  /** Section 6.1: where this member stands on their identity check. */
  async identityStatus(req: Request, res: Response, next: NextFunction) {
    try {
      const status = await identityService.statusOf(req.user!.userId);
      sendSuccess(res, "Identity status retrieved", status);
    } catch (err) { next(err); }
  }

  /**
   * Starts a Stripe Identity check and returns the hosted link.
   *
   * Reuses an open session rather than creating a second one — each created session is a
   * potential charge, and a double tap should not cost two dollars twice.
   */
  async startIdentityCheck(req: Request, res: Response, next: NextFunction) {
    try {
      const session = await identityService.startSession(req.user!.userId);
      sendSuccess(res, "Identity verification started", session);
    } catch (err) { next(err); }
  }

  /**
   * Reporting a profile, which since section 7.6 is one of four report buttons rather than the
   * only one. It goes through the same service as the other three so the duplicate rule and the
   * "cannot report your own" rule cannot drift between them; the route and its body are unchanged.
   */
  async reportUser(req: Request, res: Response, next: NextFunction) {
    try {
      const report = await reportService.report(
        req.user!.userId,
        "user",
        String(req.params.userId),
        {
          reason: req.body.reason as ReportReason,
          description: req.body.description,
          conversationId: req.body.conversationId,
        }
      );
      sendCreated(res, "Report submitted", report);
    } catch (err) { next(err); }
  }
}
