import { Router } from "express";
import { BookingController } from "../controllers/booking.controller";
import { authenticate } from "../middleware/auth.middleware";
import { validate } from "../middleware/validate.middleware";
import { upload } from "../middleware/upload.middleware";
import {
  createBookingSchema,
  declineBookingSchema,
  cancelBookingSchema,
  confirmHandoverSchema,
  ownerCancelSchema,
  confirmReturnSchema,
  disputeReturnTimeSchema,
  bookingQuerySchema,
  quoteSchema,
  refundRequestSchema,
  refundDecisionSchema,
  refundRequestQuerySchema,
  reportNotReturnedSchema,
  requestExtensionSchema,
  decideExtensionSchema,
} from "../validators/booking.validator";

const router = Router();
const ctrl = new BookingController();

router.post("/quote", validate(quoteSchema), ctrl.getQuote.bind(ctrl));

/**
 * The booking status vocabulary, localised.
 *
 * **Above `router.use(authenticate)` on purpose** — it is a vocabulary, not anybody's data, and it
 * reads nothing about the caller. It was first placed below the guard and answered
 * `Access token required` while both the Swagger block and the note to the app team called it
 * public: documentation written from the intent rather than from a request against the running
 * route. Verified against the deployed API, which is the only thing that settles it.
 *
 * It must also stay **above `GET /:id`** — one segment, same verb, so `/:id` would swallow it and
 * answer "Invalid ID format" (DO-NOT #1). Sitting here satisfies both constraints at once.
 */
router.get("/statuses", ctrl.getStatuses.bind(ctrl));

router.use(authenticate);

router.post("/", validate(createBookingSchema), ctrl.createBooking.bind(ctrl));
router.get("/sent", validate(bookingQuerySchema, "query"), ctrl.getSentBookings.bind(ctrl));
router.get("/received", validate(bookingQuerySchema, "query"), ctrl.getReceivedBookings.bind(ctrl));
/**
 * Refund requests, mounted **above** `/:id` — DO-NOT #1.
 *
 * `GET /bookings/refund-requests` is a single path segment, so registered after `/:id` it would be
 * swallowed by `getBookingById` and answer `"Invalid ID format"` with a 400. The `/:id/...` routes
 * further down are two segments and cannot collide.
 */
router.get(
  "/refund-requests",
  validate(refundRequestQuerySchema, "query"),
  ctrl.getMyRefundRequests.bind(ctrl)
);
router.put(
  "/refund-requests/:requestId/decide",
  validate(refundDecisionSchema),
  ctrl.decideRefundRequest.bind(ctrl)
);
router.put("/refund-requests/:requestId/withdraw", ctrl.withdrawRefundRequest.bind(ctrl));

/**
 * Extensions — section 3. *"Renter asks, owner accepts, extra days charged as a normal rental."*
 *
 * **These three live above `GET /:id` and that is not cosmetic.** Placed below it, a request to
 * `/bookings/extensions` is matched by `/:id` with `id = "extensions"` and answers 400 "Invalid ID
 * format" — DO-NOT #1, which this very file already demonstrates with `/refund-requests` above.
 * Written below it first, caught by reading the route order rather than by anything failing.
 *
 * `:requestId` rather than `:id`, because these address the request and not the booking.
 */
router.get("/extensions", ctrl.getMyExtensions.bind(ctrl));
router.put(
  "/extensions/:requestId/decide",
  validate(decideExtensionSchema),
  ctrl.decideExtension.bind(ctrl)
);
router.put("/extensions/:requestId/withdraw", ctrl.withdrawExtension.bind(ctrl));

router.get("/:id", ctrl.getBookingById.bind(ctrl));
router.get("/:id/cancellation-quote", ctrl.getCancellationQuote.bind(ctrl));
router.get("/:id/refund-requests", ctrl.getBookingRefundRequests.bind(ctrl));
router.post(
  "/:id/refund-request",
  validate(refundRequestSchema),
  ctrl.requestRefund.bind(ctrl)
);
router.put("/:id/accept", ctrl.acceptBooking.bind(ctrl));
router.put("/:id/decline", validate(declineBookingSchema), ctrl.declineBooking.bind(ctrl));
router.put("/:id/cancel", validate(cancelBookingSchema), ctrl.cancelBooking.bind(ctrl));
router.put("/:id/complete", ctrl.completeBooking.bind(ctrl));
/**
 * Multipart so the owner can attach evidence — a photo of the broken item, the damage, the
 * accident. `upload.array` must come before `validate`, because the text fields do not exist on
 * req.body until multer has parsed the form.
 */
router.put(
  "/:id/owner-cancel",
  upload.array("evidence", 5),
  validate(ownerCancelSchema),
  ctrl.ownerCancelBooking.bind(ctrl)
);
router.put("/:id/handover", validate(confirmHandoverSchema), ctrl.confirmHandover.bind(ctrl));
/** The renter asks. Among the other `/:id` routes, which is where it belongs. */
router.post(
  "/:id/extension",
  validate(requestExtensionSchema),
  ctrl.requestExtension.bind(ctrl)
);
router.put("/:id/return", validate(confirmReturnSchema), ctrl.confirmReturn.bind(ctrl));
/**
 * Section 3: the owner reports the item as not returned. Opens an hour after the planned end.
 *
 * It starts a 24-hour clock after which the renter is blocked from renting and the deposit is
 * settled — so the route only opens the case. The consequences are the escalation job's, because an
 * owner should not be able to block somebody's account by pressing a button.
 */
router.post(
  "/:id/not-returned",
  validate(reportNotReturnedSchema),
  ctrl.reportNotReturned.bind(ctrl)
);
router.put(
  "/:id/return/dispute",
  validate(disputeReturnTimeSchema),
  ctrl.disputeReturnTime.bind(ctrl)
);
router.post("/:id/pre-photos", upload.array("photos", 5), ctrl.uploadPrePhotos.bind(ctrl));
router.post("/:id/post-photos", upload.array("photos", 5), ctrl.uploadPostPhotos.bind(ctrl));

export default router;