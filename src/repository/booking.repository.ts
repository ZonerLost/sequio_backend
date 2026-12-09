import { BookingModel, IBooking, LIVE_BOOKING_STATUSES } from "../models/booking.model";
import mongoose from "mongoose";

export class BookingRepository {
  async create(data: Partial<IBooking>): Promise<IBooking> {
    return BookingModel.create(data);
  }

  async findById(id: string): Promise<IBooking | null> {
    return BookingModel.findById(id)
      .populate("item", "title photos dailyRate location condition owner depositAmount")
      .populate("renter", "firstName lastName profilePhoto averageRating")
      .populate("owner", "firstName lastName profilePhoto averageRating");
  }

  async findByRenter(
    renterId: string,
    status?: string,
    page = 1,
    limit = 10
  ): Promise<{ bookings: IBooking[]; total: number }> {
    const filter: Record<string, any> = { renter: renterId };
    if (status) filter.status = status;
    const [bookings, total] = await Promise.all([
      BookingModel.find(filter)
        .populate("item", "title photos dailyRate location depositAmount")
        .populate("owner", "firstName lastName profilePhoto")
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      BookingModel.countDocuments(filter),
    ]);
    return { bookings, total };
  }

  async findByOwner(
    ownerId: string,
    status?: string,
    page = 1,
    limit = 10
  ): Promise<{ bookings: IBooking[]; total: number }> {
    const filter: Record<string, any> = { owner: ownerId };
    if (status) filter.status = status;
    const [bookings, total] = await Promise.all([
      BookingModel.find(filter)
        .populate("item", "title photos dailyRate location depositAmount")
        .populate("renter", "firstName lastName profilePhoto averageRating")
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      BookingModel.countDocuments(filter),
    ]);
    return { bookings, total };
  }

  async updateStatus(
    id: string,
    status: IBooking["status"],
    extra: Partial<IBooking> = {}
  ): Promise<IBooking | null> {
    return BookingModel.findByIdAndUpdate(
      id,
      { status, ...extra },
      { new: true }
    );
  }

  /**
   * Records whether a booking has been paid, without touching `status`.
   *
   * Deliberately separate from updateStatus: payment and lifecycle are independent here, and routing
   * this through updateStatus would mean every caller had to restate the current status, which is
   * exactly how a booking gets silently moved backwards.
   */
  /**
   * A partial update that does not touch `status`.
   *
   * Callers pass **dot paths** for anything nested (`"returned.disputed.by"`). Handing
   * findByIdAndUpdate a nested object replaces the whole subdocument and silently wipes its
   * siblings — DO-NOT #3, and here it would erase the recorded return time while saving a dispute
   * about it.
   */
  async updateById(id: string, update: Record<string, unknown>): Promise<IBooking | null> {
    return BookingModel.findByIdAndUpdate(id, update, { new: true });
  }

  async setPaymentStatus(
    id: string,
    paymentStatus: IBooking["paymentStatus"]
  ): Promise<IBooking | null> {
    return BookingModel.findByIdAndUpdate(id, { paymentStatus }, { new: true });
  }

  /** The filter both the pre-check and the reconcile use, so the two cannot disagree. */
  private overlapFilter(
    itemId: string,
    startDate: Date,
    endDate: Date,
    excludeBookingId?: string
  ): Record<string, any> {
    const filter: Record<string, any> = {
      item: itemId,
      // Every status in which the item is spoken for. Forgetting a new one here double-books it.
      status: { $in: LIVE_BOOKING_STATUSES },
      $or: [
        { startDate: { $lte: endDate }, endDate: { $gte: startDate } },
      ],
    };
    if (excludeBookingId) {
      filter._id = { $ne: new mongoose.Types.ObjectId(excludeBookingId) };
    }
    return filter;
  }

  async hasConflict(
    itemId: string,
    startDate: Date,
    endDate: Date,
    excludeBookingId?: string
  ): Promise<boolean> {
    const count = await BookingModel.countDocuments(
      this.overlapFilter(itemId, startDate, endDate, excludeBookingId)
    );
    return count > 0;
  }

  /**
   * The ids of every live booking that overlaps this range, excluding one.
   *
   * `hasConflict` answers "is this range taken", which is all the pre-check needs. This answers
   * "taken by **whom**", which is what the post-insert reconcile needs: a booking that lost a race
   * has to know whether the other one is older than it, and a boolean cannot say that.
   *
   * Sorted and projected to ids only — the reconcile compares ObjectIds and reads nothing else.
   */
  async findConflictingIds(
    itemId: string,
    startDate: Date,
    endDate: Date,
    excludeBookingId?: string
  ): Promise<string[]> {
    const rows = await BookingModel.find(
      this.overlapFilter(itemId, startDate, endDate, excludeBookingId),
      { _id: 1 }
    )
      .sort({ _id: 1 })
      .lean();
    return rows.map((r) => String(r._id));
  }

  /**
   * Removes a booking that lost a creation race.
   *
   * A hard delete, which is deliberate and the one exception to this codebase's "nothing is ever
   * deleted" rule. The row is milliseconds old, was never paid, was never shown to anybody and
   * nothing references it — it is not a cancelled booking, it is a booking that should never have
   * existed. Marking it `cancelled` instead would leave the renter looking at a cancellation they
   * never made, for a rental they never had.
   */
  async deleteLostRace(id: string): Promise<void> {
    await BookingModel.deleteOne({ _id: id, status: "pending", paymentStatus: { $ne: "paid" } });
  }

  async addPhotos(
    id: string,
    type: "preRentalPhotos" | "postRentalPhotos",
    urls: string[]
  ): Promise<IBooking | null> {
    return BookingModel.findByIdAndUpdate(
      id,
      { $push: { [type]: { $each: urls } } },
      { new: true }
    );
  }
}