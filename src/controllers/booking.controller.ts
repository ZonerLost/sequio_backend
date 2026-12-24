import { Request, Response, NextFunction } from "express";
import { BookingService } from "../services/booking.service";
import { OwnerCancellationService } from "../services/owner-cancellation.service";
import { notReturnedService } from "../services/not-returned.service";
import { extensionRequestService } from "../services/extension-request.service";
import { RefundRequestService } from "../services/refund-request.service";
import { sendSuccess, sendCreated } from "../helpers/response.helper";
import { requestLanguage } from "../i18n";

const bookingService = new BookingService();
const ownerCancellationService = new OwnerCancellationService();
const refundRequestService = new RefundRequestService();

export class BookingController {
  async createBooking(req: Request, res: Response, next: NextFunction) {
    try {
      const booking = await bookingService.createBooking(req.user!.userId, req.body);
      sendCreated(res, "Booking request sent successfully", booking);
    } catch (err) { next(err); }
  }

  /**
   * Section 3: the owner reports that the item has not come back.
   *
   * Opens the case and starts the 24-hour clock. It deliberately does **not** block the renter or
   * touch the deposit — those are the escalation job's, because an owner should not be able to block
   * somebody's account by pressing a button.
   */
  async reportNotReturned(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await notReturnedService.report(
        String(req.params.id),
        req.user!.userId,
        req.body?.description
      );
      sendCreated(res, "Reported as not returned", result);
    } catch (err) { next(err); }
  }

  /**
   * The item turned up — their *"reversible if the item turns up"*.
   *
   * Admin only, because it lifts a block and closes a case. The response says plainly whether the
   * deposit was already captured, since an administrator reading "unblocked" must not assume the
   * money question is settled too.
   */
  async markItemReturned(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await notReturnedService.markReturned(
        String(req.params.id),
        req.user!.userId,
        String(req.body.note)
      );
      sendSuccess(res, "Item marked as returned", result);
    } catch (err) { next(err); }
  }

  // ── Extensions (§3) ───────────────────────────────────────

  async requestExtension(req: Request, res: Response, next: NextFunction) {
    try {
      const created = await extensionRequestService.request(
        String(req.params.id),
        req.user!.userId,
        new Date(req.body.requestedEndDate),
        req.body.message
      );
      sendCreated(res, "Extension requested", created);
    } catch (err) { next(err); }
  }

  async decideExtension(req: Request, res: Response, next: NextFunction) {
    try {
      const decided = await extensionRequestService.decide(
        String(req.params.requestId),
        req.user!.userId,
        Boolean(req.body.approve),
        req.body.note
      );
      sendSuccess(res, req.body.approve ? "Extension approved" : "Extension declined", decided);
    } catch (err) { next(err); }
  }

  async withdrawExtension(req: Request, res: Response, next: NextFunction) {
    try {
      const withdrawn = await extensionRequestService.withdraw(
        String(req.params.requestId),
        req.user!.userId
      );
      sendSuccess(res, "Extension request withdrawn", withdrawn);
    } catch (err) { next(err); }
  }

  /** Both sides see their own, each row tagged with `myRole` — the same shape as disputes. */
  async getMyExtensions(req: Request, res: Response, next: NextFunction) {
    try {
      const rows = await extensionRequestService.listMine(
        req.user!.userId,
        (req.query.role as "renter" | "owner" | "all") ?? "all"
      );
      sendSuccess(res, "Extension requests retrieved", rows);
    } catch (err) { next(err); }
  }

  async getQuote(req: Request, res: Response, next: NextFunction) {
    try {
      const { dailyRate, startDate, endDate, deliveryType, discountCode, itemId } = req.body;
      const quote = await bookingService.calculateQuote(
        Number(dailyRate),
        new Date(startDate),
        new Date(endDate),
        deliveryType,
        discountCode,
        itemId
      );
      sendSuccess(res, "Quote calculated", quote);
    } catch (err) { next(err); }
  }

  async getStatuses(req: Request, res: Response, next: NextFunction) {
    try {
      sendSuccess(res, "Booking statuses retrieved", bookingService.listStatuses(requestLanguage(req)));
    } catch (err) { next(err); }
  }

  async getSentBookings(req: Request, res: Response, next: NextFunction) {
    try {
      const { status, page, limit } = req.query;
      const result = await bookingService.getSentBookings(
        req.user!.userId,
        status as string,
        Number(page) || 1,
        Number(limit) || 10
      );
      sendSuccess(res, "Bookings retrieved", result.bookings, 200, result.pagination);
    } catch (err) { next(err); }
  }

  async getReceivedBookings(req: Request, res: Response, next: NextFunction) {
    try {
      const { status, page, limit } = req.query;
      const result = await bookingService.getReceivedBookings(
        req.user!.userId,
        status as string,
        Number(page) || 1,
        Number(limit) || 10
      );
      sendSuccess(res, "Bookings retrieved", result.bookings, 200, result.pagination);
    } catch (err) { next(err); }
  }

  async getBookingById(req: Request, res: Response, next: NextFunction) {
    try {
      const booking = await bookingService.getBookingById(
        String(req.params.id),
        req.user!.userId
      );
      sendSuccess(res, "Booking retrieved", booking);
    } catch (err) { next(err); }
  }

  async acceptBooking(req: Request, res: Response, next: NextFunction) {
    try {
      const booking = await bookingService.acceptBooking(
        String(req.params.id),
        req.user!.userId
      );
      sendSuccess(res, "Booking accepted", booking);
    } catch (err) { next(err); }
  }

  async declineBooking(req: Request, res: Response, next: NextFunction) {
    try {
      const booking = await bookingService.declineBooking(
        String(req.params.id),
        req.user!.userId,
        req.body.reason
      );
      sendSuccess(res, "Booking declined", booking);
    } catch (err) { next(err); }
  }

  async cancelBooking(req: Request, res: Response, next: NextFunction) {
    try {
      const booking = await bookingService.cancelBooking(
        String(req.params.id),
        req.user!.userId,
        req.body.reason
      );
      sendSuccess(res, "Booking cancelled", booking);
    } catch (err) { next(err); }
  }

  /**
   * What cancelling right now would refund.
   *
   * The client's requirement is that the refundable amount is shown **before** cancelling, not
   * discovered afterwards. Readable by the owner too, because the same numbers say what they keep.
   */
  async getCancellationQuote(req: Request, res: Response, next: NextFunction) {
    try {
      const quote = await bookingService.cancellationQuote(
        String(req.params.id),
        req.user!.userId
      );
      sendSuccess(res, "Cancellation quote calculated", quote);
    } catch (err) { next(err); }
  }

  async requestRefund(req: Request, res: Response, next: NextFunction) {
    try {
      const request = await refundRequestService.request(String(req.params.id), req.user!.userId, {
        amount: Number(req.body.amount),
        reason: String(req.body.reason),
      });
      sendCreated(res, "Refund request sent to the owner", request);
    } catch (err) { next(err); }
  }

  async getBookingRefundRequests(req: Request, res: Response, next: NextFunction) {
    try {
      const requests = await refundRequestService.listForBooking(
        String(req.params.id),
        req.user!.userId
      );
      sendSuccess(res, "Refund requests retrieved", requests);
    } catch (err) { next(err); }
  }

  async getMyRefundRequests(req: Request, res: Response, next: NextFunction) {
    try {
      const { status, role, page, limit } = req.query;
      const result = await refundRequestService.listMine(req.user!.userId, {
        status: status as string,
        role: role as "renter" | "owner" | undefined,
        page: Number(page) || 1,
        limit: Number(limit) || 20,
      });
      sendSuccess(res, "Refund requests retrieved", result.requests, 200, {
        page: result.page,
        limit: result.limit,
        total: result.total,
        totalPages: Math.ceil(result.total / result.limit),
        hasNext: result.page * result.limit < result.total,
        hasPrev: result.page > 1,
      });
    } catch (err) { next(err); }
  }

  async decideRefundRequest(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await refundRequestService.decide(
        String(req.params.requestId),
        req.user!.userId,
        {
          approve: Boolean(req.body.approve),
          ...(req.body.amount === undefined ? {} : { amount: Number(req.body.amount) }),
          ...(req.body.note ? { note: String(req.body.note) } : {}),
        }
      );
      sendSuccess(res, req.body.approve ? "Refund approved" : "Refund declined", result);
    } catch (err) { next(err); }
  }

  async withdrawRefundRequest(req: Request, res: Response, next: NextFunction) {
    try {
      const request = await refundRequestService.withdraw(
        String(req.params.requestId),
        req.user!.userId
      );
      sendSuccess(res, "Refund request withdrawn", request);
    } catch (err) { next(err); }
  }

  async completeBooking(req: Request, res: Response, next: NextFunction) {
    try {
      const booking = await bookingService.completeBooking(
        String(req.params.id),
        req.user!.userId
      );
      sendSuccess(res, "Booking marked as completed", booking);
    } catch (err) { next(err); }
  }

  async confirmHandover(req: Request, res: Response, next: NextFunction) {
    try {
      const booking = await bookingService.confirmHandover(
        String(req.params.id),
        req.user!.userId,
        req.body.at ? new Date(req.body.at) : undefined,
        req.body.note
      );
      sendSuccess(res, "Handover confirmed", booking);
    } catch (err) { next(err); }
  }

  async confirmReturn(req: Request, res: Response, next: NextFunction) {
    try {
      const booking = await bookingService.confirmReturn(
        String(req.params.id),
        req.user!.userId,
        req.body.at ? new Date(req.body.at) : undefined,
        req.body.note
      );
      sendSuccess(res, "Return confirmed", booking);
    } catch (err) { next(err); }
  }

  async disputeReturnTime(req: Request, res: Response, next: NextFunction) {
    try {
      const booking = await bookingService.disputeReturnTime(
        String(req.params.id),
        req.user!.userId,
        new Date(req.body.claimedAt),
        String(req.body.reason)
      );
      sendSuccess(res, "Return time contested", booking);
    } catch (err) { next(err); }
  }

  async ownerCancelBooking(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await ownerCancellationService.cancel(
        String(req.params.id),
        req.user!.userId,
        {
          reason: req.body.reason,
          explanation: String(req.body.explanation),
          evidenceFiles: req.files as Express.Multer.File[] | undefined,
        }
      );
      sendSuccess(res, "Booking cancelled", result);
    } catch (err) { next(err); }
  }

  async uploadPrePhotos(req: Request, res: Response, next: NextFunction) {
    try {
      if (!req.files || !Array.isArray(req.files) || req.files.length === 0) {
        res.status(400).json({ success: false, message: "No files uploaded" });
        return;
      }
      const booking = await bookingService.uploadRentalPhotos(
        String(req.params.id),
        req.user!.userId,
        "pre",
        req.files
      );
      sendSuccess(res, "Pre-rental photos uploaded", booking);
    } catch (err) { next(err); }
  }

  async uploadPostPhotos(req: Request, res: Response, next: NextFunction) {
    try {
      if (!req.files || !Array.isArray(req.files) || req.files.length === 0) {
        res.status(400).json({ success: false, message: "No files uploaded" });
        return;
      }
      const booking = await bookingService.uploadRentalPhotos(
        String(req.params.id),
        req.user!.userId,
        "post",
        req.files
      );
      sendSuccess(res, "Post-rental photos uploaded", booking);
    } catch (err) { next(err); }
  }
}