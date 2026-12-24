import { BookingRepository } from "../repository/booking.repository";
import { ItemRepository } from "../repository/item.repository";
import { UserModel } from "../models/user.model";
import { legalService } from "./legal.service";
import { identityService } from "./identity.service";
import {
  residencyStatusOf,
  RESIDENCY_REFUSAL_MESSAGE,
  OUTSIDE_QUEBEC_MESSAGE,
} from "../helpers/residency.helper";
import { uploadToS3 } from "../helpers/s3.helper";
import {
  withSignedBookingPhotos,
  withSignedBookingPhotosAll,
} from "../helpers/booking-photos.helper";
import { AppError } from "../middleware/error.middleware";
import { logger } from "../config/logger";
import { OwnerCancellationService } from "./owner-cancellation.service";
import { CancellationService } from "./cancellation.service";
import { RefundRequestService } from "./refund-request.service";
import { HTTP_STATUS } from "../config/constants";
import {
  BOOKING_STATUSES,
  IBooking,
  LIVE_BOOKING_STATUSES,
} from "../models/booking.model";
import { DEFAULT_LANGUAGE, Language } from "../i18n";
import { bookingStatusLabel } from "../i18n/labels";
import { buildPagination } from "../helpers/pagination.helper";
import { ATUSSA_FEE_EXPLAINER, calculatePriceBreakdown } from "../helpers/pricing.helper";
import {
  cancellationConditions,
  isPaidStatus,
  rentalStartsAt,
} from "../helpers/cancellation.helper";
import {
  AGE_REFUSAL_MESSAGE,
  UNDERAGE_REFUSAL_MESSAGE,
  ageStatusOf,
  taxRegistrationSnapshot,
} from "../helpers/compliance.helper";
import { EcoService } from "./eco.service";
import {
  notifyBookingRequest,
  notifyInstantBooking,
  notifyBookingAccepted,
  notifyBookingDeclined,
  notifyBookingCancelled,
  notifyBookingCompleted,
  notifyReturnTimeDisputed,
  notifyCancellationSettlement,
} from "../helpers/notification.triggers";

const ecoService = new EcoService();
const ownerCancellationService = new OwnerCancellationService();
const cancellationService = new CancellationService();
const refundRequestService = new RefundRequestService();
const bookingRepo = new BookingRepository();
const itemRepo = new ItemRepository();

const DELIVERY_RATE_PER_KM = 5;
const MIN_DELIVERY_FEE = 10;

// Safely get ID from either a populated object or raw ObjectId
function getId(value: any): string {
  if (!value) return "";
  if (typeof value === "object" && value._id) return value._id.toString();
  return value.toString();
}

/**
 * What delivery costs on a booking.
 *
 * **The owner's own `item.deliveryFee` is honoured only when it is actually set**, and that
 * qualifier is the whole design rather than a defensive habit. Both call sites used to pass nothing
 * at all, so every delivery was a flat $10 and the listing's `deliveryFee`, `deliveryPricing` tiers
 * and `deliveryRadius` were ignored — a documented bug. The obvious fix is to read the field, and
 * the live numbers say it would be a worse bug than the one it fixes:
 *
 * | `deliveryOptions.deliveryFee`, measured against production 2026-12-08 | |
 * |---|---|
 * | listings | 28 |
 * | offer delivery | 12 |
 * | fee **absent** | 14 |
 * | fee **exactly 0** | 12 |
 * | fee **above 0** | 2, both $10 |
 * | have a `deliveryPricing` tier list | 1 |
 *
 * **A stored `0` is the schema default, not an owner saying "free".** `deliveryOptions.deliveryFee`
 * declares `default: 0`, so twelve listings hold a zero nobody typed, and fourteen hold nothing at
 * all. Reading the field as `?? 0` would make delivery **free on every one of them** while looking
 * like a tidy-up — absent is unknown, not zero, and here so is the default (DO-NOT #13).
 *
 * So a fee **above zero** is taken as the owner's answer and used; absent and zero fall back to the
 * flat minimum. Today that changes **nothing at all**: the only two listings with a fee both say
 * $10, which is what the flat fee already charged. It starts mattering by itself the moment an
 * owner sets something else, with no second deploy and no migration.
 *
 * When the app grows a delivery-fee field it must be able to distinguish "free" from "unanswered" —
 * a nullable field, or an explicit `deliveryIsFree` — or free delivery stays unexpressible.
 *
 * `distanceKm` stays supported and is still passed by nobody: per-kilometre delivery needs the
 * renter's distance from the listing at quote time, and the client has never specified delivery
 * pricing. That belongs with the pricing phases, not ahead of them.
 */
function calculateDeliveryFee(opts?: { ownerFee?: number | null; distanceKm?: number }): number {
  const ownerFee = opts?.ownerFee;
  if (typeof ownerFee === "number" && Number.isFinite(ownerFee) && ownerFee > 0) {
    return Math.round(ownerFee);
  }
  if (!opts?.distanceKm) return MIN_DELIVERY_FEE;
  return Math.max(MIN_DELIVERY_FEE, Math.round(opts.distanceKm * DELIVERY_RATE_PER_KM));
}

// Pricing lives in one place: src/helpers/pricing.helper.ts. Do not reintroduce a local copy.
function calculatePricing(
  dailyRate: number,
  totalDays: number,
  deliveryFee: number,
  discountPercent = 0
) {
  return calculatePriceBreakdown({ dailyRate, totalDays, deliveryFee, discountPercent });
}

function validateDiscountCode(code?: string): number {
  if (!code) return 0;
  const codes: Record<string, number> = { WELCOME10: 10, ZIP5: 5 };
  return codes[code.toUpperCase()] || 0;
}

/**
 * How long before a rental starts a handover may be recorded. **One day.**
 *
 * Generous on purpose: an owner handing the item over the evening before is recording something
 * real. The guard exists to refuse the nonsense case --- a handover eleven days early, which the app
 * team reproduced --- not to police punctuality.
 */
const HANDOVER_EARLY_GRACE_MS = 24 * 60 * 60 * 1000;

export class BookingService {
  async createBooking(
    renterId: string,
    data: {
      itemId: string;
      startDate: Date;
      endDate: Date;
      deliveryType: "pickup" | "delivery";
      deliveryAddress?: IBooking["deliveryAddress"];
      pickupTimeFrom?: string;
      pickupTimeTo?: string;
      discountCode?: string;
    }
  ) {
    /**
     * The 18+ check, at the point where it matters rather than at the door.
     *
     * Renting is a contract, so this is the right place for it — but note what it does **not** do:
     * it does not block anyone from signing in, browsing or messaging. No account on this platform
     * has a date of birth, so a check at login would be an outage rather than a policy. Under the
     * default `AGE_VERIFICATION=off` this refuses nobody; see `compliance.helper.ts`.
     */
    const renterAge = ageStatusOf(
      await UserModel.findById(renterId).select("dateOfBirth").lean()
    );
    if (renterAge.blocked) {
      throw new AppError(
        renterAge.needsDateOfBirth ? AGE_REFUSAL_MESSAGE : UNDERAGE_REFUSAL_MESSAGE,
        HTTP_STATUS.FORBIDDEN
      );
    }

    /**
     * Section 6.4, rule 3: the renter ticks the same box when booking.
     *
     * Their brief says this one "already exists" — the checkbox does, in the app's checkout
     * screen, but nothing was ever recorded. A tick nobody stored cannot prove anything in a
     * dispute, which is the stated reason for the whole requirement. Refuses nobody while
     * `TERMS_ENFORCEMENT=off`.
     */
    await legalService.requireAccepted(renterId);

    /** Section 6.1, the renter side. Same switch, same default of refusing nobody. */
    const renterResidency = residencyStatusOf(
      await UserModel.findById(renterId).select("location.province").lean()
    );
    if (renterResidency.blocked) {
      throw new AppError(
        renterResidency.needsProvince ? RESIDENCY_REFUSAL_MESSAGE : OUTSIDE_QUEBEC_MESSAGE,
        HTTP_STATUS.FORBIDDEN
      );
    }

    /**
     * Section 6.1's new clause: an identity check before a renter's **first** booking. Their
     * wording, and it means a renter who has booked before is never asked again.
     */
    await identityService.requireVerified(renterId, "first_booking");

    /**
     * Section 3: a renter who has not returned somebody's item cannot rent another one.
     *
     * Checked here rather than at login, for the same reason every other gate in this codebase is:
     * locking somebody out of their own account is a different and larger act than stopping them
     * taking on a new obligation, and their brief calls this *"reversible if the item turns up"*.
     *
     * The message names the reason, because a renter refused with no explanation will contact
     * support instead of returning the item — which is the one thing this block exists to prompt.
     */
    const blockedRenter = await UserModel.findById(renterId)
      .select("rentingBlockedSince rentingBlockedReason")
      .lean();
    if (blockedRenter?.rentingBlockedSince) {
      throw new AppError(
        blockedRenter.rentingBlockedReason ||
          "You cannot book while an item from a previous rental has not been returned.",
        HTTP_STATUS.FORBIDDEN
      );
    }

    const item = await itemRepo.findById(data.itemId);
    if (!item) throw new AppError("Item not found", HTTP_STATUS.NOT_FOUND);
    if (!item.isActive || !item.availability.isAvailable) {
      throw new AppError("Item is not available for booking", HTTP_STATUS.BAD_REQUEST);
    }

    const itemOwnerId = getId(item.owner);
    if (itemOwnerId === renterId) {
      throw new AppError("You cannot book your own item", HTTP_STATUS.BAD_REQUEST);
    }

    /**
     * A suspended owner cannot receive new bookings — the third-strike consequence. Checked here
     * rather than by hiding their listings, because hiding a listing is a much bigger hammer and
     * the specification says "suspension from receiving new bookings", not "delisting".
     *
     * The message says nothing about why. Telling a renter that this particular owner has been
     * suspended for repeated cancellations is a disclosure about a third party they have no business
     * receiving.
     */
    const suspendedUntil = await ownerCancellationService.isSuspended(itemOwnerId);
    if (suspendedUntil) {
      throw new AppError(
        "This item is not accepting bookings at the moment",
        HTTP_STATUS.BAD_REQUEST
      );
    }

    const start = new Date(data.startDate);
    const end = new Date(data.endDate);
    const totalDays = Math.ceil((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24));

    const hasConflict = await bookingRepo.hasConflict(data.itemId, start, end);
    if (hasConflict) {
      throw new AppError("Item is already booked for the selected dates", HTTP_STATUS.CONFLICT);
    }

    const blockedDates = item.availability.blockedDates || [];
    const currentDate = new Date(start);
    while (currentDate <= end) {
      const isBlocked = blockedDates.some(
        (d) => new Date(d).toDateString() === currentDate.toDateString()
      );
      if (isBlocked) {
        throw new AppError("Selected dates include unavailable dates", HTTP_STATUS.BAD_REQUEST);
      }
      currentDate.setDate(currentDate.getDate() + 1);
    }

    const discountPercent = validateDiscountCode(data.discountCode);
    const deliveryFee =
      data.deliveryType === "delivery"
        ? calculateDeliveryFee({ ownerFee: item.deliveryOptions?.deliveryFee ?? null })
        : 0;
    const pricing = calculatePricing(item.dailyRate, totalDays, deliveryFee, discountPercent);

    /**
     * The owner's tax-registration status, frozen onto the booking.
     *
     * Nothing reads it yet — the tax base is unconfirmed, so there is no allocation rule to apply —
     * but it has to be captured **now** or it is gone. An owner who registers for QST next month
     * must not retroactively change how a rental that has already happened was treated, and the
     * only way to guarantee that is to record what was true when the booking was made. Same rule as
     * `pricing`, which is stored and never recomputed for exactly this reason.
     *
     * `null` when the owner has never been asked, so the field stays absent rather than recording a
     * confident "not registered" for somebody who simply has not answered.
     */
    const ownerTaxRegistration = taxRegistrationSnapshot(
      await UserModel.findById(itemOwnerId).select("taxRegistration").lean()
    );

    const booking = await bookingRepo.create({
      item: item._id,
      renter: renterId as any,
      owner: item.owner,
      startDate: start,
      endDate: end,
      totalDays,
      deliveryType: data.deliveryType,
      bookingType: item.bookingType === "instant" ? "instant" : "request",
      deliveryAddress: data.deliveryAddress,
      deliveryFee,
      pickupTimeFrom: data.pickupTimeFrom,
      pickupTimeTo: data.pickupTimeTo,
      pricing,
      ...(ownerTaxRegistration ? { ownerTaxRegistration } : {}),
      discountCode: data.discountCode,
      status: "pending",
    });

    /**
     * **The double-booking fix.** The `hasConflict` check above is a read, and the create below it
     * is a write, so two requests that arrive together both pass the check and both get a booking —
     * the item is promised to two renters and the second one pays for something somebody else is
     * holding. The pre-check is still worth having: it refuses the ordinary case cheaply and with a
     * clear message. It just cannot be the only thing standing there.
     *
     * Why this and not the obvious alternatives:
     *
     * - **A transaction does not fix it.** Two transactions can each read "no overlap" and each
     *   insert a different document; nothing conflicts, so both commit. That is write skew, and
     *   snapshot isolation permits it. It would need a contrived write to a shared document to
     *   create a conflict, which is a lock wearing a transaction's clothes.
     * - **A unique index cannot express it.** The constraint is "no two live bookings whose date
     *   ranges intersect", and an index key is a value, not a predicate.
     * - **A per-day claim collection would work** — one row per item-day, unique — but it is a
     *   second source of truth that has to stay in step with booking status forever. A claim left
     *   behind blocks an item permanently; a claim dropped too eagerly double-books it. This file
     *   already argues against keeping a second list of call sites in step.
     *
     * So: insert, then look. Every racer runs the same query, sees the same set, and compares
     * ObjectIds — which are monotonic enough that the smallest is the one that got there first. The
     * racer that finds an older overlapping booking removes itself and answers 409; the oldest
     * finds none older and keeps its booking. With three at once, two stand down and exactly one
     * survives, because all three are comparing against the same ordering rather than against each
     * other pairwise.
     *
     * **This runs before the owner is notified**, so a booking that stands down never tells anybody
     * it existed. It also catches a genuinely older booking that the pre-check missed to replica
     * lag, which is the same failure wearing a different hat.
     */
    const overlapping = await bookingRepo.findConflictingIds(
      data.itemId,
      start,
      end,
      booking._id.toString()
    );
    const mine = booking._id.toString();
    const older = overlapping.filter((id) => id < mine);
    if (older.length) {
      await bookingRepo.deleteLostRace(mine);
      throw new AppError(
        "Item is already booked for the selected dates",
        HTTP_STATUS.CONFLICT
      );
    }

    const renter = await UserModel.findById(renterId).select("firstName lastName");
    const renterName = renter ? `${renter.firstName} ${renter.lastName}` : "Someone";

    /**
     * **An instant listing is confirmed without the owner doing anything** — the client's decision,
     * 2026-12-09: *"Instant bookings confirm automatically."*
     *
     * `bookingType` has been advertised to the app since launch and **recorded** since `27630f4`,
     * but it was never honoured: every booking came out `pending` and sat waiting for an owner who
     * had already said they did not want to be asked. The listing's own setting is the authority
     * here, copied onto the booking above, so an owner who changes their mind later does not
     * retroactively un-confirm a rental somebody already has.
     *
     * It reuses the same write and the same notification as a manual acceptance rather than
     * inventing a second path, so `acceptedAt`, the status and what the renter is told cannot
     * drift between the two ways of reaching `accepted`.
     *
     * The notification is the **accepted** one, not the request one: telling an owner "X wants to
     * rent your item" about a booking they cannot decline is a prompt to do something impossible.
     * The renter is told it is confirmed, which is the thing that actually happened.
     */
    if (booking.bookingType === "instant") {
      const confirmed = await bookingRepo.updateStatus(booking._id.toString(), "accepted", {
        acceptedAt: new Date(),
      });
      notifyBookingAccepted(renterId, item.title, booking._id.toString()).catch(() => {});
      notifyInstantBooking(itemOwnerId, renterName, item.title, booking._id.toString()).catch(
        () => {}
      );
      return withSignedBookingPhotos(confirmed ?? booking);
    }

    notifyBookingRequest(itemOwnerId, renterName, item.title, booking._id.toString()).catch(() => {});

    // A new booking cannot have photos yet, so this only normalises the shape — every method that
    // returns a booking returns the same thing, with no endpoint to remember as an exception.
    return withSignedBookingPhotos(booking);
  }

  /**
   * The booking status vocabulary, for a client that wants to render a status it does not have copy
   * for. Section 6 of the 2026-12-18 hand-off.
   *
   * **A list rather than a field on each booking**, and the reason is worth keeping. Threading a
   * language through `withSignedBookingPhotos` would touch fifteen call sites across two services,
   * and any one of them left on the default would serve a French reader English labels — silently,
   * with nothing failing. That is the shape of DO-NOT #13. These are nine values that change only
   * when somebody deploys, so a client can hold them safely; the catalogue could not be handled this
   * way because an administrator edits it at runtime and a cached copy would go stale.
   *
   * Returned as an ordered array, not a map, because the order **is** the lifecycle and a client
   * building a progress indicator needs it. `value` is the stored string and the only identifier.
   */
  listStatuses(lang: Language = DEFAULT_LANGUAGE) {
    return {
      language: lang,
      statuses: BOOKING_STATUSES.map((value) => ({
        value,
        label: bookingStatusLabel(value, lang) ?? value,
        /** The states in which the renter still holds a live claim on the item. */
        live: (LIVE_BOOKING_STATUSES as readonly string[]).includes(value),
      })),
    };
  }

  async getSentBookings(renterId: string, status?: string, page = 1, limit = 10) {
    const { bookings, total } = await bookingRepo.findByRenter(renterId, status, page, limit);
    return {
      bookings: await withSignedBookingPhotosAll(bookings),
      pagination: buildPagination(total, page, limit),
    };
  }

  async getReceivedBookings(ownerId: string, status?: string, page = 1, limit = 10) {
    const { bookings, total } = await bookingRepo.findByOwner(ownerId, status, page, limit);
    return {
      bookings: await withSignedBookingPhotosAll(bookings),
      pagination: buildPagination(total, page, limit),
    };
  }

  async getBookingById(bookingId: string, userId: string) {
    const booking = await bookingRepo.findById(bookingId);
    if (!booking) throw new AppError("Booking not found", HTTP_STATUS.NOT_FOUND);
    const isParty = getId(booking.renter) === userId || getId(booking.owner) === userId;
    // This check is what makes signing the photos safe — see booking-photos.helper.ts.
    if (!isParty) throw new AppError("Access denied", HTTP_STATUS.FORBIDDEN);
    return withSignedBookingPhotos(booking);
  }

  async acceptBooking(bookingId: string, ownerId: string) {
    const booking = await bookingRepo.findById(bookingId);
    if (!booking) throw new AppError("Booking not found", HTTP_STATUS.NOT_FOUND);
    if (getId(booking.owner) !== ownerId) {
      throw new AppError("Access denied", HTTP_STATUS.FORBIDDEN);
    }
    if (booking.status !== "pending") {
      throw new AppError("Booking is no longer pending", HTTP_STATUS.BAD_REQUEST);
    }

    const result = await bookingRepo.updateStatus(bookingId, "accepted", { acceptedAt: new Date() });

    // Use getId to safely extract item ID
    const itemId = getId(booking.item);
    const item = await itemRepo.findById(itemId);
    notifyBookingAccepted(getId(booking.renter), item?.title ?? "your item", bookingId).catch(() => {});

    return withSignedBookingPhotos(result);
  }

  async declineBooking(bookingId: string, ownerId: string, reason?: string) {
    const booking = await bookingRepo.findById(bookingId);
    if (!booking) throw new AppError("Booking not found", HTTP_STATUS.NOT_FOUND);
    if (getId(booking.owner) !== ownerId) {
      throw new AppError("Access denied", HTTP_STATUS.FORBIDDEN);
    }
    if (booking.status !== "pending") {
      throw new AppError("Booking is no longer pending", HTTP_STATUS.BAD_REQUEST);
    }

    const result = await bookingRepo.updateStatus(bookingId, "declined", { declineReason: reason } as any);

    const itemId = getId(booking.item);
    const item = await itemRepo.findById(itemId);
    notifyBookingDeclined(getId(booking.renter), item?.title ?? "your item", bookingId).catch(() => {});

    return withSignedBookingPhotos(result);
  }

  /**
   * The renter cancels, and the refund policy decides what that costs them.
   *
   * **The order is deliberate and matches the owner-cancellation path**: the booking is cancelled
   * first, then the money is settled. A refund Stripe refuses must not leave the booking live, the
   * renter still committed and the item blocked — it leaves a cancelled booking and a visible
   * `refundOutstanding` that support can retry.
   *
   * `ready_for_handover` is cancellable too. It is the state a booking is in during the hours
   * immediately before pickup, which is exactly the window the under-24h tier describes; refusing
   * there would mean a renter who cannot collect the item has no way out, and the policy already
   * answers what it costs them (nothing comes back).
   */
  async cancelBooking(bookingId: string, renterId: string, reason?: string) {
    const booking = await bookingRepo.findById(bookingId);
    if (!booking) throw new AppError("Booking not found", HTTP_STATUS.NOT_FOUND);
    if (getId(booking.renter) !== renterId) {
      throw new AppError("Access denied", HTTP_STATUS.FORBIDDEN);
    }
    if (!["pending", "accepted", "ready_for_handover"].includes(booking.status)) {
      throw new AppError("Booking cannot be cancelled at this stage", HTTP_STATUS.BAD_REQUEST);
    }

    const result = await bookingRepo.updateStatus(bookingId, "cancelled", {
      cancelReason: reason,
      cancelledAt: new Date(),
    } as any);

    const settlement = await cancellationService.settle(bookingId, "renter");

    // The 24-48h band leaves the renter with a claim on the other half that only the owner can
    // grant. Opening it here, pre-filled, is what turns "the owner may approve" into something an
    // owner can actually do.
    if (settlement.tier === "partial" && settlement.ownerApprovableCents > 0) {
      await refundRequestService.openCancellationBalance(bookingId, settlement.quote);
    }

    const itemId = getId(booking.item);
    const item = await itemRepo.findById(itemId);
    const renter = await UserModel.findById(renterId).select("firstName lastName");
    const renterName = renter ? `${renter.firstName} ${renter.lastName}` : "Someone";
    notifyBookingCancelled(getId(booking.owner), renterName, item?.title ?? "your item", bookingId).catch(() => {});
    // A second notification, carrying the money. The first says a booking is off; an owner who
    // keeps part of the price, or is being asked to give the rest back, needs to be told which.
    notifyCancellationSettlement(
      getId(booking.owner),
      item?.title ?? "your item",
      bookingId,
      cancellationService.settlementMessage(settlement.quote, settlement)
    ).catch(() => {});

    // Awaited: `withSignedBookingPhotos` is async, and spreading the promise instead of its value
    // would put `then` on the response and drop every booking field.
    const signed = (await withSignedBookingPhotos(result)) as unknown as Record<string, unknown>;

    return {
      ...signed,
      cancellation: {
        tier: settlement.tier,
        refundCents: settlement.refundCents,
        refundOutstanding: settlement.refundOutstanding,
        ownerApprovableCents: settlement.ownerApprovableCents,
        timeZone: settlement.quote.timeZone,
        hoursBeforeStart: settlement.quote.hoursUntilStart,
      },
    };
  }

  /** What cancelling right now would refund, for either party. See `cancellation.service.ts`. */
  async cancellationQuote(bookingId: string, userId: string) {
    return cancellationService.quote(bookingId, userId);
  }

  async completeBooking(bookingId: string, ownerId: string) {
    const booking = await bookingRepo.findById(bookingId);
    if (!booking) throw new AppError("Booking not found", HTTP_STATUS.NOT_FOUND);
    if (getId(booking.owner) !== ownerId) {
      throw new AppError("Access denied", HTTP_STATUS.FORBIDDEN);
    }
    /**
     * **`accepted` is deliberately not on this list any more**, and that removal is the fix for a
     * live data-corruption bug reported by the app team on 2026-12-17.
     *
     * `accepted` was accepted here, so a single call completed a booking that was **unpaid** and
     * whose rental **had not started** — four days early, in their reproduction. Completion is not
     * a status change; it is the trigger for everything that treats a rental as having happened:
     *
     * - the renter is told "your rental is complete, leave a review";
     * - the eco ledger credits the CO2 of a rental nobody took (40 kg, in their test);
     * - the listing's rental count goes up;
     * - and the booking becomes payout-eligible, so an owner can be paid for nothing.
     *
     * The lifecycle then wedges: `handover` and `return` both refuse a completed booking, so the
     * rental that never happened can never be recorded as happening either.
     */
    if (!["active", "awaiting_return", "returned_awaiting_inspection"].includes(booking.status)) {
      throw new AppError(
        `A ${booking.status} booking cannot be completed. A rental is completed after it has ` +
          "started — confirm the handover first.",
        HTTP_STATUS.BAD_REQUEST
      );
    }

    /**
     * **The item must actually have changed hands.** The status check above mostly implies this —
     * only `confirmHandover` writes `active` — but "mostly" is how the original bug got in, and a
     * future status added to that list would quietly reopen it. `handover.at` is the fact itself.
     */
    if (!booking.handover?.at) {
      throw new AppError(
        "No handover is recorded for this rental, so it cannot be completed. Confirm the handover " +
          "first.",
        HTTP_STATUS.BAD_REQUEST
      );
    }

    /**
     * **And it must have been paid for**, because completion makes it payout-eligible and fires the
     * renter's review prompt. `isPaidStatus` covers the payout states and `partially_refunded`, so
     * a refunded-but-real rental still completes.
     *
     * Unlike `confirmHandover` — which only *warns* on an unpaid booking, because refusing to
     * record what physically happened would strand the renter — this one refuses. Nothing is
     * stranded by not completing: the rental is already recorded as active, and the booking
     * completes the moment the payment lands.
     */
    if (!isPaidStatus(booking.paymentStatus)) {
      throw new AppError(
        `This booking has not been paid for (${booking.paymentStatus}), so it cannot be completed.`,
        HTTP_STATUS.BAD_REQUEST
      );
    }

    const updated = await bookingRepo.updateStatus(bookingId, "completed", { completedAt: new Date() } as any);

    const itemId = getId(booking.item);
    const item = await itemRepo.findById(itemId);
    itemRepo.incrementRentals(itemId);
    ecoService.recordEcoImpact(bookingId, itemId).catch((err) => {
      console.error("Eco impact error:", err);
    });
    notifyBookingCompleted(getId(booking.renter), item?.title ?? "your item", bookingId).catch(() => {});

    return withSignedBookingPhotos(updated);
  }

  /**
   * Records that the item actually changed hands.
   *
   * **Either party may confirm**, deliberately. Whoever has their phone out at the kerb does it, and
   * requiring the owner would mean a renter who has the drill in their hands cannot start the clock.
   * Who confirmed it is recorded, so a later disagreement has something to point at.
   *
   * `at` may be backdated up to seven days, because the confirmation usually happens after the
   * event — the handover is at the door, the tap is on the bus home — and every deadline downstream
   * runs from the real time, not the tap.
   */
  async confirmHandover(bookingId: string, userId: string, at?: Date, note?: string) {
    const booking = await bookingRepo.findById(bookingId);
    if (!booking) throw new AppError("Booking not found", HTTP_STATUS.NOT_FOUND);

    const isParty = getId(booking.renter) === userId || getId(booking.owner) === userId;
    if (!isParty) throw new AppError("Access denied", HTTP_STATUS.FORBIDDEN);

    if (booking.handover?.at) {
      throw new AppError("Handover was already confirmed for this booking", HTTP_STATUS.BAD_REQUEST);
    }
    if (!["accepted", "ready_for_handover"].includes(booking.status)) {
      throw new AppError(
        `A ${booking.status} booking cannot be handed over`,
        HTTP_STATUS.BAD_REQUEST
      );
    }

    /**
     * **Not before the rental is nearly due.** The app team handed over a booking that started in
     * **eleven days** and it was accepted, which turned `active` into a state that says nothing
     * about whether the renter has the item.
     *
     * The window is generous on purpose — a day — because an owner handing the drill over the
     * evening before is recording something real, and this guard exists to refuse nonsense rather
     * than to police punctuality. Backdating is unaffected: `at` is still accepted up to seven days
     * in the past, since the confirmation usually happens after the event.
     *
     * Read through `rentalStartsAt` and never off `startDate` (DO-NOT #16): 18 of 22 bookings store
     * it at 00:00 UTC, which in Montreal is 19:00 the previous evening, so the raw value would make
     * this guard five hours wrong and, near midnight, a day wrong.
     */
    const item = await itemRepo.findById(getId(booking.item));
    const startsAt = rentalStartsAt(booking as never, (item?.location as never) ?? null).at;
    if (Date.now() < startsAt.getTime() - HANDOVER_EARLY_GRACE_MS) {
      throw new AppError(
        "This rental has not started yet, so a handover cannot be recorded for it. You can confirm " +
          "the handover from the day before it begins.",
        HTTP_STATUS.BAD_REQUEST
      );
    }

    // Not a hard refusal: an owner who hands the item over before the money lands has taken a
    // commercial risk, but refusing to record what physically happened would leave the booking
    // permanently stuck and the renter holding the item with no record of it.
    if (!isPaidStatus(booking.paymentStatus)) {
      logger.warn("Handover confirmed on a booking that is not paid", {
        bookingId,
        paymentStatus: booking.paymentStatus,
      });
    }

    const actualAt = at ?? new Date();
    const updated = await bookingRepo.updateStatus(bookingId, "active", {
      "handover.at": actualAt,
      "handover.confirmedBy": userId,
      "handover.confirmedAt": new Date(),
      ...(note ? { "handover.note": note } : {}),
    } as Record<string, unknown>);

    return withSignedBookingPhotos(updated);
  }

  /**
   * Records that the item actually came back. **This starts the 24-hour inspection clock**, which is
   * why the time matters rather than just the fact.
   *
   * Either party may confirm, for the same reason as handover. An early return is recorded as what
   * it is — the inspection window runs from the real return time even when that is before the agreed
   * end date — and it does **not** by itself refund anything: the specification is explicit that a
   * voluntary early return creates no automatic refund, only the right to ask for one.
   */
  async confirmReturn(bookingId: string, userId: string, at?: Date, note?: string) {
    const booking = await bookingRepo.findById(bookingId);
    if (!booking) throw new AppError("Booking not found", HTTP_STATUS.NOT_FOUND);

    const isParty = getId(booking.renter) === userId || getId(booking.owner) === userId;
    if (!isParty) throw new AppError("Access denied", HTTP_STATUS.FORBIDDEN);

    if (booking.returned?.at) {
      throw new AppError("The return was already confirmed", HTTP_STATUS.BAD_REQUEST);
    }
    if (!["active", "awaiting_return"].includes(booking.status)) {
      throw new AppError(
        `A ${booking.status} booking cannot be returned`,
        HTTP_STATUS.BAD_REQUEST
      );
    }

    /**
     * **An item cannot come back if it never went out.** The status check above implies this today,
     * because only `confirmHandover` writes `active` and `advance-booking-states` only moves
     * `active` → `awaiting_return` — but that is an implication across three files, and the
     * `complete` bug beside this one is exactly what happens when a guard rests on one.
     *
     * Stating the fact directly also makes the error useful: "confirm the handover first" is
     * actionable, where "an accepted booking cannot be returned" leaves the owner guessing.
     */
    if (!booking.handover?.at) {
      throw new AppError(
        "No handover is recorded for this rental, so there is nothing to return. Confirm the " +
          "handover first.",
        HTTP_STATUS.BAD_REQUEST
      );
    }

    const actualAt = at ?? new Date();
    if (booking.handover?.at && actualAt < booking.handover.at) {
      throw new AppError(
        "The return time cannot be before the handover time",
        HTTP_STATUS.BAD_REQUEST
      );
    }

    const updated = await bookingRepo.updateStatus(bookingId, "returned_awaiting_inspection", {
      "returned.at": actualAt,
      "returned.confirmedBy": userId,
      "returned.confirmedAt": new Date(),
      ...(note ? { "returned.note": note } : {}),
    } as Record<string, unknown>);

    return withSignedBookingPhotos(updated);
  }

  /**
   * Contests a return time the other party recorded.
   *
   * The specification requires "a resolution process if the parties disagree on return time", and
   * this is it: the disagreement is recorded against the booking for an administrator to settle. It
   * deliberately does **not** move the recorded time — letting one party overwrite the other's
   * account would make the record worth nothing, and the 24-hour claim window hangs off it.
   *
   * Only the party who did *not* confirm it may contest, and only once.
   */
  async disputeReturnTime(bookingId: string, userId: string, claimedAt: Date, reason: string) {
    const booking = await bookingRepo.findById(bookingId);
    if (!booking) throw new AppError("Booking not found", HTTP_STATUS.NOT_FOUND);

    const isParty = getId(booking.renter) === userId || getId(booking.owner) === userId;
    if (!isParty) throw new AppError("Access denied", HTTP_STATUS.FORBIDDEN);

    if (!booking.returned?.at) {
      throw new AppError("No return time has been recorded yet", HTTP_STATUS.BAD_REQUEST);
    }
    if (booking.returned.confirmedBy && getId(booking.returned.confirmedBy) === userId) {
      throw new AppError(
        "You recorded this return time yourself",
        HTTP_STATUS.BAD_REQUEST
      );
    }
    if (booking.returned.disputed?.at) {
      throw new AppError("This return time has already been contested", HTTP_STATUS.BAD_REQUEST);
    }
    if (booking.handover?.at && claimedAt < booking.handover.at) {
      throw new AppError(
        "The time you are claiming is before the item was handed over",
        HTTP_STATUS.BAD_REQUEST
      );
    }

    const updated = await bookingRepo.updateById(bookingId, {
      "returned.disputed.by": userId,
      "returned.disputed.at": new Date(),
      "returned.disputed.claimedAt": claimedAt,
      "returned.disputed.reason": reason,
    } as Record<string, unknown>);

    const other =
      getId(booking.renter) === userId ? getId(booking.owner) : getId(booking.renter);
    notifyReturnTimeDisputed(other, bookingId, reason).catch(() => {});

    return withSignedBookingPhotos(updated);
  }

  async uploadRentalPhotos(
    bookingId: string,
    userId: string,
    type: "pre" | "post",
    files: Express.Multer.File[]
  ) {
    const booking = await bookingRepo.findById(bookingId);
    if (!booking) throw new AppError("Booking not found", HTTP_STATUS.NOT_FOUND);
    if (getId(booking.owner) !== userId) {
      throw new AppError("Only the owner can upload rental photos", HTTP_STATUS.FORBIDDEN);
    }
    if (type === "pre" && booking.status !== "accepted") {
      throw new AppError("Pre-rental photos can only be uploaded after booking is accepted", HTTP_STATUS.BAD_REQUEST);
    }
    if (type === "post" && booking.status !== "completed") {
      throw new AppError("Post-rental photos can only be uploaded after booking is completed", HTTP_STATUS.BAD_REQUEST);
    }

    const urls = await Promise.all(
      files.map((f) => uploadToS3(f.buffer, f.mimetype, `bookings/${bookingId}/${type}-rental`))
    );

    const field = type === "pre" ? "preRentalPhotos" : "postRentalPhotos";
    const updated = await bookingRepo.addPhotos(bookingId, field, urls);
    // Signed here too: the app renders the strip straight after an upload, and a raw URL there would
    // 403 exactly like it used to.
    return withSignedBookingPhotos(updated);
  }

  async calculateQuote(
    dailyRate: number,
    startDate: Date,
    endDate: Date,
    deliveryType: "pickup" | "delivery",
    discountCode?: string,
    itemId?: string
  ) {
    const totalDays = Math.ceil(
      (new Date(endDate).getTime() - new Date(startDate).getTime()) / (1000 * 60 * 60 * 24)
    );
    if (totalDays < 1) throw new AppError("Invalid date range", HTTP_STATUS.BAD_REQUEST);

    const discountPercent = validateDiscountCode(discountCode);

    /**
     * Read the owner's delivery fee from the listing when the caller says which listing it is, so
     * the quote and the booking compute the same number from the same source. The lookup happens
     * here rather than in the controller because controllers do not touch mongoose, and it is
     * skipped entirely for a pickup or when no `itemId` was sent — which is every call from the
     * app today.
     */
    const quotedItem =
      itemId && deliveryType === "delivery" ? await itemRepo.findById(itemId) : null;
    const deliveryFee =
      deliveryType === "delivery"
        ? calculateDeliveryFee({ ownerFee: quotedItem?.deliveryOptions?.deliveryFee ?? null })
        : 0;
    const pricing = calculatePricing(dailyRate, totalDays, deliveryFee, discountPercent);

    // The client renders this behind the "?" next to Atussa Fee; serving it keeps one wording.
    return {
      totalDays,
      deliveryFee,
      pricing,
      // Empty under 2026-11: the renter sees no fee line, so there is nothing to explain and the
      // "?" should not be rendered at all.
      atussaFeeExplainer: pricing.model === "2026-11" ? "" : ATUSSA_FEE_EXPLAINER,
      /**
       * The cancellation conditions, served here because the client's requirement is that they are
       * shown **before** the booking is made — and this endpoint is what the Book screen already
       * calls. One wording from the API rather than three copies in three clients.
       */
      cancellationConditions: cancellationConditions(),
    };
  }
}