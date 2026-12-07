import { Router } from "express";

import { LegalController } from "../controllers/legal.controller";
import { authenticate } from "../middleware/auth.middleware";
import { validate } from "../middleware/validate.middleware";
import { acceptLegalSchema } from "../validators/legal.validator";

const router = Router();
const ctrl = new LegalController();

/**
 * Reading the documents is public, because a prospective member has to be able to read the terms
 * before creating an account to agree to them.
 *
 * `/pending` and `/accept` are declared **above** `/:slug` — a one-segment route below it would
 * be swallowed and answer "that document has not been published yet" (DO-NOT #1).
 */
router.get("/", ctrl.list.bind(ctrl));
router.get("/pending", authenticate, ctrl.pending.bind(ctrl));
router.get("/my-acceptances", authenticate, ctrl.myAcceptances.bind(ctrl));
router.post("/accept", authenticate, validate(acceptLegalSchema), ctrl.accept.bind(ctrl));
router.get("/:slug", ctrl.read.bind(ctrl));

export default router;
