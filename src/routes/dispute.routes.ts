import { Router } from "express";
import { DisputeController } from "../controllers/dispute.controller";
import { authenticate, authorize } from "../middleware/auth.middleware";
import { validate } from "../middleware/validate.middleware";
import { upload } from "../middleware/upload.middleware";
import {
  createDisputeSchema,
  resolveDisputeSchema,
  disputeQuerySchema,
  updateDisputeStatusSchema,
  openClaimSchema,
  respondToClaimSchema,
  decideClaimSchema,
  claimQuerySchema,
} from "../validators/dispute.validator";

const router = Router();
const ctrl = new DisputeController();

router.use(authenticate);

// ── User routes ──────────────────────────────────────────
router.post("/", validate(createDisputeSchema), ctrl.createDispute.bind(ctrl));
router.get("/my", validate(disputeQuerySchema, "query"), ctrl.getMyDisputes.bind(ctrl));
/**
 * Section 4 - claims. A claim **is** a dispute (the client confirmed that on 9 December), so it
 * lives on this router and inherits the evidence upload, the signed reads and the admin queue.
 *
 * **These sit above `GET /:id` and that is load-bearing.** Below it, `/disputes/claims` is matched
 * by `/:id` with `id = "claims"` and answers 400 "Invalid ID format" - DO-NOT #1, which bit the
 * extension routes two commits ago. `scripts/security-invariants-run.cjs` now checks for it.
 */
router.get("/claims", ctrl.getMyClaims.bind(ctrl));
router.post(
  "/claims/open/:bookingId",
  validate(openClaimSchema),
  ctrl.openClaim.bind(ctrl)
);
router.put(
  "/claims/:id/respond",
  validate(respondToClaimSchema),
  ctrl.respondToClaim.bind(ctrl)
);

router.get("/:id", ctrl.getDisputeById.bind(ctrl));
router.post("/:id/evidence", upload.array("evidence", 5), ctrl.uploadEvidence.bind(ctrl));
router.put("/:id/cancel", ctrl.cancelDispute.bind(ctrl));

// ── Admin routes ─────────────────────────────────────────
router.get("/", authorize("admin"), validate(disputeQuerySchema, "query"), ctrl.getAllDisputes.bind(ctrl));
/**
 * The administrator's claim queue, and the ruling that settles one.
 *
 * `GET /admin/claims` is **above `GET /admin/:id`** for the same reason as the block further up:
 * `/admin/:id` matches `/admin/claims` with `id = "claims"`, so placed below it the queue would
 * answer 400 for a dispute id that does not exist. Two segments each, so the generic one wins
 * whichever is first - which is exactly the case the naive version of the invariant check missed.
 */
router.get(
  "/admin/claims",
  authorize("admin"),
  validate(claimQuerySchema, "query"),
  ctrl.getClaimsAdmin.bind(ctrl)
);
router.put(
  "/admin/claims/:id/decide",
  authorize("admin"),
  validate(decideClaimSchema),
  ctrl.decideClaim.bind(ctrl)
);

router.get("/admin/:id", authorize("admin"), ctrl.getDisputeByIdAdmin.bind(ctrl));
router.put("/admin/:id/resolve", authorize("admin"), validate(resolveDisputeSchema), ctrl.resolveDispute.bind(ctrl));
router.put(
  "/admin/:id/status",
  authorize("admin"),
  validate(updateDisputeStatusSchema),
  ctrl.updateDisputeStatus.bind(ctrl)
);

export default router;