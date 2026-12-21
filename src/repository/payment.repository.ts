import {
  PaymentModel,
  IPayment,
  SavedPaymentMethodModel,
  ISavedPaymentMethod,
  PaymentStatus,
} from "../models/payment.model";

/**
 * How long an unconfirmed `pending` payment stays in a member's history. **24 hours.**
 *
 * Long enough that a checkout interrupted by a phone call still shows up; short enough that
 * yesterday's abandoned attempts are not read as money owed.
 */
const ABANDONED_PENDING_MS = 24 * 60 * 60 * 1000;

export class PaymentRepository {
  // ── Payments ──────────────────────────────────────────────

  async create(data: Partial<IPayment>): Promise<IPayment> {
    return PaymentModel.create(data);
  }

  // What a transaction row needs to render: who, what booking, and which card it was paid with.
  private static readonly METHOD_FIELDS = "type label card.brand card.last4";

  async findById(id: string): Promise<IPayment | null> {
    return PaymentModel.findById(id)
      .populate("booking", "startDate endDate totalDays item")
      .populate("payer", "firstName lastName")
      .populate("payee", "firstName lastName")
      .populate("paymentMethod", PaymentRepository.METHOD_FIELDS);
  }

  /** Only a completed payment blocks another attempt; a failed one must not. */
  async findCompletedByBooking(bookingId: string): Promise<IPayment | null> {
    return PaymentModel.findOne({ booking: bookingId, status: "completed" });
  }

  /**
   * The booking's payment that is **not yet settled** — pending *or* authorized.
   *
   * It filtered on `pending` alone, and adding the `authorized` status on 2026-12-17 silently broke
   * it: once `recordAuthorization` flipped the row, a repeat `create-intent` found nothing here,
   * skipped the whole reuse branch, and wrote a **second payment row for the same booking and the
   * same PaymentIntent**. Found in production on 2026-12-21 on the app team's held booking, ten
   * hours before its capture was due.
   *
   * The consequence was not a tidy duplicate. At capture time the job would have found both rows,
   * captured the intent once, and failed on the second with "already captured" --- and a failed
   * capture starts the renter's 24-hour grace **and tells them their payment failed**. A day later
   * `expire-unpaid-captures` would have cancelled a booking that was paid for, because `accepted` is
   * in `LIVE_BOOKING_STATUSES`.
   *
   * This is the same shape as the capture job filter fixed in the same change: **adding a status to
   * an enum means auditing every query that names the old one.** The enum is not the contract.
   */
  async findUnsettledByBooking(bookingId: string): Promise<IPayment | null> {
    return PaymentModel.findOne({
      booking: bookingId,
      status: { $in: ["pending", "authorized"] },
    });
  }

  /** @deprecated Use `findUnsettledByBooking` --- this misses an authorized hold. */
  async findPendingByBooking(bookingId: string): Promise<IPayment | null> {
    return this.findUnsettledByBooking(bookingId);
  }

  async findByPaymentIntentId(paymentIntentId: string): Promise<IPayment | null> {
    return PaymentModel.findOne({ stripePaymentIntentId: paymentIntentId });
  }

  async findForUser(
    userId: string,
    role: "payer" | "payee" | "all",
    page = 1,
    limit = 10
  ): Promise<{ payments: IPayment[]; total: number }> {
    const who =
      role === "payer"
        ? { payer: userId }
        : role === "payee"
          ? { payee: userId }
          : { $or: [{ payer: userId }, { payee: userId }] };

    /**
     * **Hide an abandoned checkout, keep a live one.**
     *
     * Every `create-intent` writes a `pending` row, and one the renter never confirmed stays
     * `pending` forever --- so a member who opened the payment sheet three times and closed it twice
     * read three CA$132.22 "pending" charges in their history. Reported by the app team on
     * 2026-12-17 as their #10.
     *
     * Dropping `pending` altogether would be wrong: a renter who is mid-checkout, or whose sheet is
     * open on another device, has a genuinely pending payment and should see it. So the line is
     * **age**, not status. A Stripe intent nobody has confirmed within a day is abandoned in every
     * practical sense, and the next attempt creates or reuses its own.
     *
     * `authorized` is never hidden whatever its age --- the card is held, the money is real, and the
     * capture may legitimately be days away. `failed` is kept too: a declined card is history the
     * renter wants to see, not noise.
     */
    const abandoned = new Date(Date.now() - ABANDONED_PENDING_MS);
    const filter = {
      $and: [
        who,
        { $nor: [{ status: "pending", createdAt: { $lt: abandoned } }] },
      ],
    };

    const [payments, total] = await Promise.all([
      PaymentModel.find(filter)
        .populate("booking", "startDate endDate item")
        .populate("payer", "firstName lastName")
        .populate("payee", "firstName lastName")
        .populate("paymentMethod", PaymentRepository.METHOD_FIELDS)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      PaymentModel.countDocuments(filter),
    ]);
    return { payments, total };
  }

  async updateStatus(
    id: string,
    status: PaymentStatus,
    extra: Partial<IPayment> = {}
  ): Promise<IPayment | null> {
    return PaymentModel.findByIdAndUpdate(
      id,
      { status, ...extra },
      { new: true }
    );
  }

  // ── Saved Payment Methods ─────────────────────────────────

  /**
   * The invariant across these four methods: a user with at least one saved method has exactly one
   * default. The first method saved becomes the default even without asking, and the flag is always
   * *set* before the others are cleared — clearing first leaves a window with no default at all.
   */
  async saveMethod(data: Partial<ISavedPaymentMethod>): Promise<ISavedPaymentMethod> {
    const existing = await SavedPaymentMethodModel.countDocuments({ user: data.user });
    const isDefault = data.isDefault || existing === 0;

    const created = await SavedPaymentMethodModel.create({ ...data, isDefault });
    if (isDefault) {
      await SavedPaymentMethodModel.updateMany(
        { user: data.user, _id: { $ne: created._id } },
        { isDefault: false }
      );
    }
    return created;
  }

  async getMethodsByUser(userId: string): Promise<ISavedPaymentMethod[]> {
    return SavedPaymentMethodModel.find({ user: userId }).sort({ isDefault: -1, createdAt: -1 });
  }

  async findMethodById(id: string, userId: string): Promise<ISavedPaymentMethod | null> {
    return SavedPaymentMethodModel.findOne({ _id: id, user: userId });
  }

  /**
   * Looks a saved card up by the id Stripe knows it by, which is how a replayed
   * `setup_intent.succeeded` webhook is recognised as one already recorded. Stripe replays, so
   * without this a renter would collect the same card several times.
   */
  async findMethodByStripeId(stripePaymentMethodId: string): Promise<ISavedPaymentMethod | null> {
    return SavedPaymentMethodModel.findOne({ stripePaymentMethodId });
  }

  /**
   * The card to charge off-session at −48h: the renter's default if it is chargeable, otherwise the
   * most recent one that is.
   *
   * **`stripePaymentMethodId` must exist**, which is what excludes every row written before section
   * 0's third window — those hold only a label and cannot be charged (DO-NOT #13: absent is
   * unknown, not false). A default that is decorative must not shadow a real card behind it.
   */
  async findChargeableMethod(userId: string): Promise<ISavedPaymentMethod | null> {
    return SavedPaymentMethodModel.findOne({
      user: userId,
      stripePaymentMethodId: { $exists: true, $ne: null },
    })
      .sort({ isDefault: -1, createdAt: -1 })
      .exec();
  }

  /** Returns the deleted document so the caller can 404, and the promoted default if one was needed. */
  async deleteMethod(
    id: string,
    userId: string
  ): Promise<{ deleted: ISavedPaymentMethod | null; promoted: ISavedPaymentMethod | null }> {
    const deleted = await SavedPaymentMethodModel.findOneAndDelete({ _id: id, user: userId });
    if (!deleted) return { deleted: null, promoted: null };

    // Removing the default would otherwise leave the user with none.
    let promoted: ISavedPaymentMethod | null = null;
    if (deleted.isDefault) {
      promoted = await SavedPaymentMethodModel.findOneAndUpdate(
        { user: userId },
        { isDefault: true },
        { sort: { createdAt: -1 }, new: true }
      );
    }
    return { deleted, promoted };
  }

  /** Null when the id is not this user's, so the caller can 404 instead of silently clearing flags. */
  async setDefaultMethod(id: string, userId: string): Promise<ISavedPaymentMethod | null> {
    const target = await SavedPaymentMethodModel.findOneAndUpdate(
      { _id: id, user: userId },
      { isDefault: true },
      { new: true }
    );
    if (!target) return null;

    await SavedPaymentMethodModel.updateMany(
      { user: userId, _id: { $ne: target._id } },
      { isDefault: false }
    );
    return target;
  }
}