import { Router } from "express";
import { ReviewController } from "../controllers/review.controller";
import { authenticate, authorize } from "../middleware/auth.middleware";
import { validate } from "../middleware/validate.middleware";
import { reportHandler } from "../controllers/report.controller";
import { reportTargetSchema } from "../validators/report.validator";
import { createReviewSchema, reviewQuerySchema } from "../validators/review.validator";

const router = Router();
const ctrl = new ReviewController();

router.get("/user/:userId", validate(reviewQuerySchema, "query"), ctrl.getUserReviews.bind(ctrl));
router.get("/item/:itemId", validate(reviewQuerySchema, "query"), ctrl.getItemReviews.bind(ctrl));

router.use(authenticate);

/**
 * `authorize("admin")` was missing here, so `authenticate` alone let **any** signed-in member read
 * every review on the platform — including the ones an administrator reads to moderate. The route
 * is named `/admin/all` and answered to everybody; nothing in the response said so. Every other
 * admin route in this repo pairs the two (see `adminGuard` in `admin.routes.ts`).
 */
router.get(
  "/admin/all",
  authorize("admin"),
  validate(reviewQuerySchema, "query"),
  ctrl.getAllReviews.bind(ctrl)
);
router.post("/", validate(createReviewSchema), ctrl.submitReview.bind(ctrl));
/** Section 7.6 — a review is reportable, and 7.7 lets staff remove one. */
router.post(
  "/:id/report",
  validate(reportTargetSchema),
  reportHandler("review", "id")
);
router.get("/my", validate(reviewQuerySchema, "query"), ctrl.getMyReviews.bind(ctrl));
router.get("/pending", ctrl.getPendingReviews.bind(ctrl));

export default router;