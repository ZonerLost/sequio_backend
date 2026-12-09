import { signUrls } from "./s3.helper";
import { ADDRESS_VISIBLE_STATUSES, maskLocation } from "./location-privacy.helper";
import { depositFor, holdWindowWarning } from "./deposit.helper";
import type { BookingStatus } from "../models/booking.model";

/**
 * Serves a booking's pre/post-rental condition photos as short-lived signed URLs.
 *
 * `bookings/<id>/pre-rental` and `.../post-rental` are deliberately **not** in the S3 bucket policy,
 * unlike `item-photos/` and `profile-photos/`. These are damage records — the evidence that settles
 * who pays for a scratch — and they routinely show the inside of someone's home, their vehicle, their
 * belongings. A permanent world-readable URL for that is a privacy leak that can never be withdrawn,
 * so they get the same treatment as dispute evidence: stored private, served signed, and reachable
 * only through an endpoint that has already checked the caller is a party to the booking (or an
 * admin).
 *
 * Until this existed, the upload returned a raw URL that answered **403 to everyone**. The POST
 * succeeded, the database was correct and the API response looked perfectly healthy, so the only
 * symptom was a broken thumbnail in the app — which is why it survived a month after being reported.
 * Verified against real objects on 2026-09-28 and re-confirmed on 2026-10-28.
 *
 * Three things not to break:
 *
 * 1. **The database keeps the raw URL.** `deleteFromS3` recovers the key with
 *    `split(".amazonaws.com/")[1]`, so persisting a signed URL breaks deletion permanently. This
 *    returns a plain copy; it never writes.
 * 2. **Every path that returns a booking must go through this**, including the mutations and the
 *    admin panel, so the response shape does not depend on which endpoint produced it. A single
 *    endpoint that forgets is a screen full of broken images.
 * 3. **The ownership check is load-bearing.** Signing is only safe because `getBookingById` refuses
 *    a caller who is neither party. Loosen that and the photos are effectively public again.
 */

/** One hour — long enough to open a booking and zoom a photo; short enough that a shared link dies. */
export const PHOTO_URL_TTL_SECONDS = 3600;

/**
 * Section 5.4, on the item a booking carries.
 *
 * Every booking read populates `item` with its `location`, so hiding the address on the listing
 * screen and returning it on the booking screen would hide nothing at all. The entitlement here is
 * simpler than on a listing: the booking **is** the entitlement, so its own status decides.
 *
 * It lives inside the photo wrapper on purpose rather than at nine call sites. That wrapper is
 * already the one thing every path returning a booking goes through — seven in `booking.service`
 * and two admin reads — and `scripts/booking-photos-run.cjs` asserts against the source that none
 * of them forgets it. A second list of call sites to keep in step is the bug this avoids.
 *
 * An administrator read is masked too, which is a deliberate over-reach: an admin who needs the
 * address has the listing itself, and the booking screen is not where that belongs.
 */
const maskItemAddressUnlessConfirmed = (plain: Record<string, unknown>): void => {
  const item = plain.item as Record<string, unknown> | null | undefined;
  if (!item || typeof item !== "object" || !item.location) return;

  const status = plain.status as BookingStatus | undefined;
  if (status && ADDRESS_VISIBLE_STATUSES.includes(status)) return;

  plain.item = { ...item, location: maskLocation(item.location as never) };
};


/**
 * Section 2 and 2.3: what deposit this booking carries, and the warning the **owner** must see
 * before accepting a rental longer than a single hold can cover.
 *
 * It rides on the booking read rather than on `acceptBooking`, and that is the requirement rather
 * than a convenience: their §2.3 says *"warn the owner **before he accepts**"*. A warning returned
 * by the accept call arrives after the decision, which is no warning at all. This puts it next to
 * the Accept button.
 *
 * Inside this wrapper for the same reason the address masking is — it is the one thing every path
 * returning a booking goes through, and `scripts/booking-photos-run.cjs` asserts against the source
 * that none of them forgets it. A second list of call sites to keep in step is the bug that avoids.
 *
 * **`deposit.amountCents: 0` is the normal answer today.** Only 3 of 28 listings carry an
 * owner-chosen amount; the rest hold a zero nobody typed or nothing at all. `ownerSetAmount`
 * distinguishes those, so a client can prompt the owner to set one rather than quietly reporting
 * "no deposit" as though it were a decision.
 */
const attachDepositInfo = (plain: Record<string, unknown>): void => {
  const item = plain.item as Record<string, unknown> | null | undefined;
  // `endDate` is what the window is measured from; without it there is nothing to decide.
  if (!plain.endDate) return;

  const decision = depositFor(
    plain as never,
    (item?.depositAmount as number | undefined) ?? null,
    (item?.location as never) ?? null
  );

  plain.deposit = {
    amountCents: decision.holdCents,
    /** False means the owner was never asked, not that they declined one (DO-NOT #13). */
    ownerSetAmount: decision.ownerSetAmount,
    holdUntil: decision.holdUntil,
    /**
     * Only set while the owner can still act on it. Showing "this rental is too long for a hold" on
     * a booking already under way is noise about a decision nobody can take back.
     */
    holdWindowWarning:
      decision.exceedsHoldWindow && plain.status === "pending"
        ? holdWindowWarning(decision)
        : null,
    exceedsHoldWindow: decision.exceedsHoldWindow,
  };
};

export const withSignedBookingPhotos = async <T>(booking: T): Promise<T> => {
  if (!booking) return booking;

  const doc = booking as unknown as { toObject?: () => Record<string, unknown> };
  const plain: Record<string, unknown> =
    typeof doc.toObject === "function"
      ? doc.toObject()
      : { ...(booking as unknown as Record<string, unknown>) };

  maskItemAddressUnlessConfirmed(plain);
  attachDepositInfo(plain);

  const pre = plain.preRentalPhotos as string[] | undefined;
  const post = plain.postRentalPhotos as string[] | undefined;
  // Nothing to sign, and nothing to promise about expiry — but the address above is already done.
  if (!pre?.length && !post?.length) return plain as unknown as T;

  const [signedPre, signedPost] = await Promise.all([
    signUrls(pre, PHOTO_URL_TTL_SECONDS),
    signUrls(post, PHOTO_URL_TTL_SECONDS),
  ]);
  plain.preRentalPhotos = signedPre;
  plain.postRentalPhotos = signedPost;
  // So a client knows when to refetch, rather than discovering expiry as a broken image.
  plain.photoUrlsExpireAt = new Date(Date.now() + PHOTO_URL_TTL_SECONDS * 1000);

  return plain as unknown as T;
};

/** The same, for a page of bookings. */
export const withSignedBookingPhotosAll = <T>(bookings: T[]): Promise<T[]> =>
  Promise.all(bookings.map((b) => withSignedBookingPhotos(b)));
