import mongoose from "mongoose";

import { ReviewModel, IReview } from "../models/review.model";

export class ReviewRepository {
  async create(data: Partial<IReview>): Promise<IReview> {
    return ReviewModel.create(data);
  }

  async existsByBookingAndType(
    bookingId: string,
    type: IReview["type"]
  ): Promise<boolean> {
    const count = await ReviewModel.countDocuments({ booking: bookingId, type });
    return count > 0;
  }

  async findByReviewee(
    revieweeId: string,
    page = 1,
    limit = 10
  ): Promise<{ reviews: IReview[]; total: number }> {
    const [reviews, total] = await Promise.all([
      ReviewModel.find({ reviewee: revieweeId })
        .populate("reviewer", "firstName lastName profilePhoto")
        .populate("item", "title photos")
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      ReviewModel.countDocuments({ reviewee: revieweeId }),
    ]);
    return { reviews, total };
  }

  async findByItem(
    itemId: string,
    page = 1,
    limit = 10
  ): Promise<{ reviews: IReview[]; total: number }> {
    const [reviews, total] = await Promise.all([
      ReviewModel.find({ item: itemId, type: "renter_to_item" })
        .populate("reviewer", "firstName lastName profilePhoto")
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      ReviewModel.countDocuments({ item: itemId, type: "renter_to_item" }),
    ]);
    return { reviews, total };
  }

  async findByReviewer(
    reviewerId: string,
    page = 1,
    limit = 10
  ): Promise<{ reviews: IReview[]; total: number }> {
    const [reviews, total] = await Promise.all([
      ReviewModel.find({ reviewer: reviewerId })
        .populate("reviewee", "firstName lastName profilePhoto")
        .populate("item", "title photos")
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      ReviewModel.countDocuments({ reviewer: reviewerId }),
    ]);
    return { reviews, total };
  }

  /**
   * **`new mongoose.Types.ObjectId(...)`, not the raw string** — DO-NOT #5.
   *
   * Mongoose casts a string id inside `find()` but **not** inside `aggregate()`, so
   * `{ $match: { reviewee: "65f..." } }` compares a string against an ObjectId, matches nothing,
   * and returns an empty result that looks exactly like "this person has no reviews". That is why
   * every rating on this platform had been `0` since launch while reviews were being written
   * normally: `updateUserRating` stored the 0 this returned.
   *
   * Section 5.5 of the client's November brief asks for search results ordered partly by rating,
   * which is what finally made this urgent — ranking on a column that is always zero produces an
   * order that looks random and reads as a broken ranking rather than a broken rating.
   */
  async getAverageRating(
    revieweeId: string
  ): Promise<{ average: number; total: number }> {
    if (!mongoose.Types.ObjectId.isValid(revieweeId)) return { average: 0, total: 0 };
    const result = await ReviewModel.aggregate([
      { $match: { reviewee: new mongoose.Types.ObjectId(revieweeId) } },
      {
        $group: {
          _id: null,
          average: { $avg: "$rating" },
          total: { $sum: 1 },
        },
      },
    ]);
    if (!result.length) return { average: 0, total: 0 };
    return {
      average: parseFloat(result[0].average.toFixed(1)),
      total: result[0].total,
    };
  }

  /** Same cast, same reason as `getAverageRating` above. */
  async getItemAverageRating(
    itemId: string
  ): Promise<{ average: number; total: number }> {
    if (!mongoose.Types.ObjectId.isValid(itemId)) return { average: 0, total: 0 };
    const result = await ReviewModel.aggregate([
      { $match: { item: new mongoose.Types.ObjectId(itemId), type: "renter_to_item" } },
      {
        $group: {
          _id: null,
          average: { $avg: "$rating" },
          total: { $sum: 1 },
        },
      },
    ]);
    if (!result.length) return { average: 0, total: 0 };
    return {
      average: parseFloat(result[0].average.toFixed(1)),
      total: result[0].total,
    };
  }

  async findAll(
    page = 1,
    limit = 10
  ): Promise<{ reviews: IReview[]; total: number }> {
    const [reviews, total] = await Promise.all([
      ReviewModel.find()
        .populate("reviewer", "firstName lastName profilePhoto")
        .populate("reviewee", "firstName lastName profilePhoto")
        .populate("item", "title photos")
        .populate("booking", "startDate endDate")
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      ReviewModel.countDocuments(),
    ]);
    return { reviews, total };
  }
}