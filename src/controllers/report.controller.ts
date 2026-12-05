import { NextFunction, Request, Response } from "express";

import { sendCreated } from "../helpers/response.helper";
import { reportService } from "../services/report.service";
import { ReportTargetKind } from "../models/user-report.model";

/**
 * One handler for all four report buttons (section 7.6).
 *
 * Bound per route with the kind and the parameter name it lives under, so a listing report and a
 * review report cannot drift apart — they are the same code with a different noun.
 */
export const reportHandler =
  (kind: ReportTargetKind, param: string) =>
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const report = await reportService.report(
        req.user!.userId,
        kind,
        String(req.params[param]),
        {
          reason: req.body.reason,
          description: req.body.description,
          conversationId: req.body.conversationId,
        }
      );
      sendCreated(res, "Report submitted", report);
    } catch (err) {
      next(err);
    }
  };
