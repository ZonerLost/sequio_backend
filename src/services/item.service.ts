import { ItemRepository } from "../repository/item.repository";
import { UserRepository } from "../repository/user.repository";
import { uploadToS3, deleteFromS3 } from "../helpers/s3.helper";
import { AppError } from "../middleware/error.middleware";
import {
  AGE_REFUSAL_MESSAGE,
  UNDERAGE_REFUSAL_MESSAGE,
  ageStatusOf,
} from "../helpers/compliance.helper";
import { AddressParts } from "../helpers/geocoding.helper";
import { findProhibitedContent } from "../helpers/text-filter.helper";
import { findOwnPolicyTerms } from "../helpers/listing-rules.helper";
import { legalService } from "./legal.service";
import { identityService } from "./identity.service";
import {
  residencyStatusOf,
  RESIDENCY_REFUSAL_MESSAGE,
  OUTSIDE_QUEBEC_MESSAGE,
} from "../helpers/residency.helper";
import {
  LocationViewer,
  withLocationPrivacy,
  withLocationPrivacyAll,
} from "../helpers/location-privacy.helper";
import {
  resolveCoordinates,
  coordinateFields,
  coordinateUpdate,
  withinRadius,
  attachDistance,
  isValidLatLng,
  LatLng,
} from "../helpers/location.helper";
import {
  catalogLabelLookup,
  withCatalogLabels,
  withCatalogLabelsAll,
} from "../helpers/catalog-labels.helper";
import { DEFAULT_LANGUAGE, Language } from "../i18n";
import { HTTP_STATUS, CONSTANTS } from "../config/constants";
import { IItem, IWeeklySchedule, PaginationMeta } from "../types";
import { CO2_BY_CATEGORY } from "../models/eco.model";
import { classify } from "../helpers/classification.helper";
import {
  placeInTaxonomy,
  categoryFilter,
  taxonomyFilter,
  recordClassificationFeedback,
  ItemTaxonomy,
  Placement,
} from "../helpers/catalog-mapping.helper";
import { listingReviewService } from "./listing-review.service";
import {
  CategoryModel,
  SubcategoryModel,
  ItemTypeModel,
} from "../models/catalog.model";

const userRepo = new UserRepository();

const BOOST_DURATION_DAYS = 7;
const BOOST_PRICE_CAD = 9.99;

/** Radius used when a caller gives a centre but no distance. Kilometres, like every radius here. */
/**
 * What a visitor is allowed to see.
 *
 * `isPaused: { $ne: true }` and not `isPaused: false`, because Mongo does not match a missing field
 * against false. 12 of 28 listings were created before the field existed, so a plain `false` hid 10
 * active listings from every browse, search and feed — invisible to the whole app, with nothing in
 * the owner UI to explain it. Pausing is an explicit action nobody could have taken before the
 * feature shipped, so an absent flag means not paused.
 *
 * Same trap as `booking.paymentStatus`: a schema default applies to new documents only, never
 * retroactively.
 */
const visibleToPublic = (): FilterQuery => ({ isActive: true, isPaused: { $ne: true } });

const DEFAULT_RADIUS_KM = 20;

/**
 * The centre of a radius search, or null when the caller did not give a usable one.
 *
 * A radius with no centre is meaningless, so it is ignored rather than guessed at — and 0,0 is
 * rejected by isValidLatLng, because an uninitialised device location must not quietly return the
 * listings nearest the Gulf of Guinea.
 */
function centreOf(lat: unknown, lng: unknown): LatLng | null {
  if (lat === undefined || lat === null || lat === "" || lng === undefined || lng === null || lng === "")
    return null;
  const point = { lat: Number(lat), lng: Number(lng) };
  return isValidLatLng(point) ? point : null;
}

/**
 * The same keyword search as `$text`, expressed as a regex.
 *
 * Only used when a search is combined with `sortBy=distance`: that path goes through `$geoNear`,
 * which must be an aggregation's first stage and refuses `$text` in its `query`. A regex is the
 * poorer search — no stemming, no relevance ranking — but it composes, which beats refusing the
 * combination outright. The input is escaped: an unescaped user string is a regex injection, and
 * something like `(a+)+$` is a denial of service all by itself.
 */
function keywordFilter(search: string): FilterQuery {
  const safe = search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rx = { $regex: safe, $options: "i" };
  return { $or: [{ title: rx }, { description: rx }, { tags: rx }] };
}

type FilterQuery = Record<string, any>;

const itemRepo = new ItemRepository();

function getOwnerId(item: IItem): string {
  const owner = item.owner as any;
  return owner._id ? owner._id.toString() : owner.toString();
}

/**
 * Section 5.2: a listing may not carry contact details.
 *
 * **Title and description only.** The location fields are deliberately exempt — an address there
 * is the entire point of the field, and who may see it is section 5.4's business, not this rule's.
 * Running the filter over `location.address` would make it impossible to list anything.
 *
 * 422 rather than 400, matching the prohibited-item refusal: the request is well formed and the
 * content is what is refused. `errors` carries the rules that fired so the app can show its own
 * French copy rather than parsing an English sentence.
 */
const assertListingTextIsClean = (fields: {
  title?: unknown;
  description?: unknown;
  usageNotes?: unknown;
}): void => {
  const str = (v: unknown) => (typeof v === "string" ? v : null);

  /**
   * Two checks over the same text, because they refuse different things.
   *
   * §5.2 refuses **contact details** — a way to take the deal off the platform. §5.1 refuses the
   * owner **setting their own terms** about money, deposit, cancellation or damage, which is a
   * contract Atussa will not honour and the renter will believe. An owner can hit one without the
   * other, so both run and both report.
   *
   * `usageNotes` is checked by both. It exists so there is somewhere legitimate to write "indoor
   * use only" — not a way around the rules by writing them one field over.
   */
  const hits = [
    ...findProhibitedContent(str(fields.title)),
    ...findProhibitedContent(str(fields.description)),
    ...findProhibitedContent(str(fields.usageNotes)),
    ...findOwnPolicyTerms(str(fields.description)),
    ...findOwnPolicyTerms(str(fields.usageNotes)),
  ];
  if (!hits.length) return;

  // A rule that fires in two fields is one problem, not two. Both hit kinds carry the same
  // `{ rule, message }` shape, so the message is read off them directly rather than through
  // either helper's own formatter — which would only take its own kind.
  const unique = hits.filter((h, i) => hits.findIndex((o) => o.rule === h.rule) === i);
  throw new AppError(unique.map((h) => h.message).join(" "), HTTP_STATUS.UNPROCESSABLE, {
    blockedBy: unique.map((h) => h.rule),
  });
};

/**
 * Opening hours for a listing whose owner never visited the availability screens.
 *
 * The 28 listings that predate this are untouched: a default is for a value nobody ever supplied,
 * and rewriting an existing owner's schedule would be a guess about their business (DO-NOT #13).
 */
const OPEN_FROM = "09:00 AM";
const OPEN_TO = "06:00 PM";
/**
 * Written out rather than built with `Object.fromEntries`, which widens the keys to `string` and
 * no longer satisfies `IWeeklySchedule`'s seven named days. The explicit form is also the one a
 * reader can check against the screen the owner would have filled in.
 */
const openAllWeek = (): IWeeklySchedule => {
  const open = { enabled: true, allDay: false, startTime: OPEN_FROM, endTime: OPEN_TO };
  return {
    scheduleType: "recurring",
    recurringDays: {
      monday: { ...open },
      tuesday: { ...open },
      wednesday: { ...open },
      thursday: { ...open },
      friday: { ...open },
      saturday: { ...open },
      sunday: { ...open },
    },
    specificDates: [],
  };
};

/** Fills in only what the client left out, so an explicit schedule always wins. */
const defaultSchedules = (fields: Record<string, unknown>) => ({
  ...(fields.pickupSchedule ? {} : { pickupSchedule: openAllWeek() }),
  ...(fields.deliverySchedule ? {} : { deliverySchedule: openAllWeek() }),
});

export class ItemService {
  /**
   * Creates a listing, after deciding where it belongs and whether it may exist at all.
   *
   * `subcategory` and `itemType` are request-only: they are folded into `taxonomy` and never
   * stored at the top level. The response therefore carries `taxonomy`, not the three fields that
   * were sent — the same shape difference `location.coordinates` and `location.geo` already have.
   */
  async createItem(
    ownerId: string,
    data: Partial<IItem> & { subcategory?: string; itemType?: string }
  ): Promise<IItem> {
    const { subcategory, itemType, ...fields } = data;

    assertListingTextIsClean(fields);

    /**
     * The 18+ check. Listing an item is entering into contracts, same as renting one.
     *
     * Only `createItem` is gated, not `updateItem`: an owner who can no longer list must still be
     * able to manage, pause and correct the listings they already have, and must still be able to
     * see the bookings on them. Blocking edits would strand renters mid-rental to make a point.
     * Refuses nobody under the default `AGE_VERIFICATION=off`.
     */
    const ownerAge = ageStatusOf(await userRepo.findById(ownerId));
    if (ownerAge.blocked) {
      throw new AppError(
        ownerAge.needsDateOfBirth ? AGE_REFUSAL_MESSAGE : UNDERAGE_REFUSAL_MESSAGE,
        HTTP_STATUS.FORBIDDEN
      );
    }

    /**
     * Section 6.4, rule 2: the owner must accept the Terms before the listing goes online.
     *
     * Refuses nobody while `TERMS_ENFORCEMENT=off`, which is the default and the live setting —
     * the deployed app has no checkbox to tick. Like the age gate, this is on **creating** a
     * listing and not on editing one: an owner who has not yet accepted a new version must still
     * be able to correct and pause listings people have already booked.
     */
    await legalService.requireAccepted(ownerId);

    /**
     * Section 6.1: Atussa is Quebec only. Refuses nobody while `RESIDENCY_ENFORCEMENT=off`,
     * which is the default — 38 of 39 accounts have no usable province, eleven of them owners.
     */
    const ownerResidency = residencyStatusOf(await userRepo.findById(ownerId));
    if (ownerResidency.blocked) {
      throw new AppError(
        ownerResidency.needsProvince ? RESIDENCY_REFUSAL_MESSAGE : OUTSIDE_QUEBEC_MESSAGE,
        HTTP_STATUS.FORBIDDEN
      );
    }

    /** Section 6.1: an identity check before publishing. Off by default — each one costs ~$2. */
    await identityService.requireVerified(ownerId, "publish_listing");

    /**
     * Where the listing belongs, and whether the Prohibited and Restricted Items Policy allows it.
     *
     * **422, not 400.** The request was perfectly well formed; the answer is that this item may not
     * be rented out here. A client that lumps every non-2xx together still shows `message`, which
     * names the policy reason, so the distinction costs nothing and tells an honest story in the
     * logs.
     */
    const placement = await placeInTaxonomy({
      title: fields.title,
      category: fields.category,
      subcategory,
      itemType,
    });
    if (!placement.allowed) {
      throw new AppError(placement.reason as string, HTTP_STATUS.UNPROCESSABLE);
    }

    /**
     * Fill in coordinates from the address text when the client did not send any.
     *
     * Almost no listing had them: the app has no GPS button and no map picker, so the only path was
     * typing decimal degrees by hand, which nobody does. 8 of 28 listings had a point. Without
     * coordinates a listing cannot appear on the map or in any "near me" result, however complete
     * the rest of it looks — so geocoding the city/province/country the owner already typed is the
     * difference between a listing being findable and not.
     *
     * Never fatal. A geocoder outage must not stop someone listing an item.
     */
    const resolved = await resolveCoordinates(
      data.location as (AddressParts & { coordinates?: unknown }) | undefined
    );

    const created = await itemRepo.create({
      ...fields,
      /**
       * **A new listing gets bookable hours, because the schema's defaults add up to none.**
       *
       * `daySlotSchema.enabled` defaults to `false`, so an owner who publishes without walking
       * through the availability screens records seven closed days --- which reads as "this owner
       * is never available" rather than "the owner was never asked". The app team hit this on
       * 2026-12-17 and had to enable all seven days by hand before a booking would go through.
       *
       * 09:00--18:00 every day is the obvious opening hours and matches `DEFAULT_HANDOVER_HOUR`,
       * which is what `rentalStartsAt` already assumes for a booking with no pickup time. An owner
       * who wants different hours changes them; one who never looks is bookable, which is the
       * outcome they wanted when they listed the item.
       *
       * Only on create, and only when the client sent nothing. A schema default would apply to
       * every write and materialise the whole weekly object on documents that never had one.
       */
      ...defaultSchedules(fields),
      taxonomy: placement.taxonomy as IItem["taxonomy"],
      ...(resolved && fields.location
        ? { location: { ...fields.location, ...coordinateFields(resolved.point, resolved) } }
        : {}),
      owner: ownerId as unknown as IItem["owner"],
    });

    /**
     * What we suggested against what they chose. Deliberately not awaited and never fatal — the
     * listing exists, and an analytics write must not turn a success into an error the owner
     * responds to by submitting again.
     */
    if (fields.title) {
      void recordClassificationFeedback({
        title: fields.title,
        suggestion: placement.suggestion,
        chosen: placement.taxonomy,
        listing: created._id,
      });
    }

    /**
     * Open a moderation task if this listing needs a human — it was published either with no
     * taxonomy at all, or pointing at a prohibited type too weakly to refuse outright.
     *
     * **The listing is already created and stays visible.** This is a review queue, not
     * pre-moderation: holding back every listing the classifier cannot place would hide them
     * silently, which is the failure that hid 10 of 23 active listings the last time a filter was
     * written against a field most rows did not have.
     *
     * Not awaited and guarded, like the feedback write above and for the same reason — an owner
     * must not fail to publish because a moderation row would not save (DO-NOT #8).
     */
    void listingReviewService.enqueueFromPlacement(created, placement).catch(() => {});

    return created;
  }

  /**
   * @param viewer who is asking, for section 5.4. An absent viewer is anonymous, and an
   *   anonymous caller never sees an exact address.
   */
  async getItems(
    query: Record<string, unknown>,
    viewer: LocationViewer = {},
    lang: Language = DEFAULT_LANGUAGE
  ) {
    const {
      page = 1,
      limit = 10,
      category,
      subcategory,
      itemType,
      city,
      minPrice,
      maxPrice,
      condition,
      search,
      sortBy,
      sortOrder,
      lat,
      lng,
      radius,
      distance,
    } = query;

    const filter: FilterQuery = visibleToPublic();

    /**
     * Taxonomy filters go into `$and`, not onto the filter directly.
     *
     * `categoryFilter` returns an `$or` (the legacy field *or* the taxonomy field), and
     * `keywordFilter` below returns an `$or` of its own. Two top-level `$or` keys cannot coexist in
     * one object — the second assignment wins and the first filter vanishes without a word, which
     * on a search endpoint means quietly returning the wrong listings.
     */
    const conditions: Record<string, unknown>[] = [];
    if (category) conditions.push(await categoryFilter(String(category)));
    if (subcategory) conditions.push(taxonomyFilter("subcategory", String(subcategory)));
    if (itemType) conditions.push(taxonomyFilter("itemType", String(itemType)));
    if (conditions.length) filter.$and = conditions;

    if (city) filter["location.city"] = { $regex: city, $options: "i" };
    if (condition) filter.condition = condition;
    if (minPrice || maxPrice) {
      filter.dailyRate = {};
      if (minPrice) filter.dailyRate.$gte = Number(minPrice);
      if (maxPrice) filter.dailyRate.$lte = Number(maxPrice);
    }

    const centre = centreOf(lat, lng);
    /**
     * `distance` is the name the app already sends and means the same thing; `radius` wins when
     * both are present. Both are kilometres.
     */
    const radiusKm = Number(radius ?? distance ?? DEFAULT_RADIUS_KM);

    /**
     * sortBy=distance needs a centre to measure from. Without one it falls back to the default
     * order instead of erroring: a map screen that has not got a GPS fix yet should still show
     * listings.
     */
    const byDistance = sortBy === "distance" && centre !== null;
    /**
     * Section 5.5's order, and **the default** since 2026-12-07: distance, rating, price and
     * listing quality, with boost as a lift rather than an override. See
     * `relevance.helper.ts`.
     *
     * An explicit `sortBy` still wins, so a client asking for `price` or `createdAt` gets
     * exactly that — the change is only to what happens when nobody asks for anything, which
     * is what browse does.
     */
    const byRelevance =
      !byDistance && (!sortBy || sortBy === "relevance" || sortBy === "distance");

    if (search) {
      Object.assign(
        filter,
        byDistance ? keywordFilter(search as string) : { $text: { $search: search as string } }
      );
    }

    const pageSize = Math.min(Number(limit), CONSTANTS.MAX_PAGE_SIZE);
    const { items: rows, total } = byDistance
      ? await itemRepo.findManyNearby(filter, {
          near: centre as LatLng,
          radiusKm,
          page: Number(page),
          limit: pageSize,
        })
      : byRelevance
      ? await itemRepo.findManyByRelevance(filter, {
          near: centre,
          radiusKm: centre ? radiusKm : undefined,
          page: Number(page),
          limit: pageSize,
        })
      : await itemRepo.findMany(
          { ...filter, ...(centre ? withinRadius(centre, radiusKm) : {}) },
          {
            page: Number(page),
            limit: pageSize,
            // Neither "distance" nor "relevance" is a stored field, so neither can be a mongoose
            // sort key. Both are handled above; this is the belt-and-braces for a future caller.
            sortBy:
              sortBy === "distance" || sortBy === "relevance"
                ? "createdAt"
                : (sortBy as string),
            sortOrder: sortOrder as "asc" | "desc",
          }
        );

    const items = attachDistance(rows, centre);

    const totalPages = Math.ceil(total / Number(limit));
    const pagination: PaginationMeta = {
      page: Number(page),
      limit: Number(limit),
      total,
      totalPages,
      hasNext: Number(page) < totalPages,
      hasPrev: Number(page) > 1,
    };

    // Labels last, after masking, because masking already produced the plain objects these spread
    // from — and one lookup serves the whole page (section G of the 2026-12-18 hand-off).
    const labels = await catalogLabelLookup();
    return {
      items: withCatalogLabelsAll(withLocationPrivacyAll(items, viewer), labels, lang),
      pagination,
    };
  }

  async getFeed(
    query: { lat?: number; lng?: number; radius?: number; limit?: number },
    viewer: LocationViewer = {},
    lang: Language = DEFAULT_LANGUAGE
  ) {
    const { lat, lng, radius = DEFAULT_RADIUS_KM, limit = 10 } = query;
    const baseFilter: FilterQuery = visibleToPublic();
    const centre = centreOf(lat, lng);

    const [nearMe, popular, recent] = await Promise.all([
      /**
       * "Near me" is ordered by distance, not by age — that is what the heading promises. It used
       * to be a bounding box sorted by createdAt, so the first card was the newest listing in a
       * 40 km square, which could easily be the furthest one in the section.
       */
      centre
        ? itemRepo.findManyNearby(baseFilter, { near: centre, radiusKm: radius, page: 1, limit })
        : Promise.resolve({ items: [], total: 0 }),
      itemRepo.findMany(baseFilter, { page: 1, limit, sortBy: "totalRentals", sortOrder: "desc" }),
      itemRepo.findMany(baseFilter, { page: 1, limit, sortBy: "createdAt", sortOrder: "desc" }),
    ]);

    // Distance goes on all three sections when a centre is known: a renter wants "how far away is
    // this" on every card, not only on the nearby one.
    // Masking runs after `attachDistance`, which already returns plain objects. Distance is
    // computed from the real point and then the point is rounded — a renter still sees an
    // accurate "2.3 km away" on a card whose pin is a circle.
    const labels = await catalogLabelLookup();
    const shape = (rows: IItem[]) =>
      withCatalogLabelsAll(withLocationPrivacyAll(attachDistance(rows, centre), viewer), labels, lang);

    return {
      nearMe: shape(nearMe.items),
      popular: shape(popular.items),
      recent: shape(recent.items),
    };
  }

  async getItemById(
    id: string,
    viewer: LocationViewer = {},
    lang: Language = DEFAULT_LANGUAGE
  ): Promise<Record<string, unknown>> {
    const item = await itemRepo.findById(id);
    if (!item) throw new AppError("Item not found", HTTP_STATUS.NOT_FOUND);
    return withCatalogLabels(withLocationPrivacy(item, viewer), await catalogLabelLookup(), lang);
  }

  /**
   * An owner's own listings are labelled too. They are the one read path with no location masking —
   * an owner always sees their own address — so the labels go on the raw rows.
   */
  async getMyListings(ownerId: string, lang: Language = DEFAULT_LANGUAGE) {
    const rows = await itemRepo.findByOwner(ownerId);
    return withCatalogLabelsAll(rows, await catalogLabelLookup(), lang);
  }

  async updateItem(
    itemId: string,
    ownerId: string,
    data: Partial<IItem> & { subcategory?: string; itemType?: string }
  ): Promise<IItem> {
    const item = await itemRepo.findById(itemId);
    if (!item) throw new AppError("Item not found", HTTP_STATUS.NOT_FOUND);
    if (getOwnerId(item) !== ownerId)
      throw new AppError("Forbidden", HTTP_STATUS.FORBIDDEN);
    const update: Record<string, unknown> = {};
    const { subcategory, itemType, ...fields } = data;

    // Editing contact details into a listing has to be refused for the same reason creating one
    // with them is — otherwise the rule is one PUT away from being bypassed, exactly like the
    // prohibited-item check below.
    assertListingTextIsClean(fields);

    /**
     * Re-place the listing when anything that decides its place changed.
     *
     * Merged against what is stored, so an update sending only `itemType` keeps the existing title
     * and category rather than classifying a fragment. The title is included because editing a
     * listing into a prohibited item has to be refused for the same reason creating one is —
     * otherwise the policy is one PUT away from being bypassed.
     */
    // Hoisted out of the block below so the moderation hook at the end of this method can see it.
    // Null when nothing that decides placement changed, which is also when there is nothing new
    // for a reviewer to look at.
    let replacement: Placement | null = null;
    if (fields.category || fields.title || subcategory || itemType) {
      const current = item.taxonomy as ItemTaxonomy | undefined;
      const placement = await placeInTaxonomy({
        title: fields.title ?? item.title,
        category: fields.category ?? item.category,
        subcategory: subcategory ?? current?.subcategory ?? null,
        itemType: itemType ?? current?.itemType ?? null,
      });
      if (!placement.allowed) {
        throw new AppError(placement.reason as string, HTTP_STATUS.UNPROCESSABLE);
      }
      replacement = placement;
      // Dot paths, never a nested object: assigning `taxonomy` would replace the whole
      // subdocument and drop whatever it is not carrying (DO-NOT #3).
      for (const [k, v] of Object.entries(placement.taxonomy)) update[`taxonomy.${k}`] = v;
    }

    /**
     * Re-geocode when the address text changed but no coordinates came with it.
     *
     * The merge matters: an update may send only `city`, so the text is read on top of what is
     * already stored rather than geocoding a fragment on its own. And if the client sent explicit
     * coordinates, resolveCoordinates returns those untouched and nothing is looked up.
     */
    if (data.location && typeof data.location === "object") {
      const incoming = data.location as AddressParts & { coordinates?: unknown };
      const merged: AddressParts & { coordinates?: unknown } = {
        address: incoming.address ?? item.location?.address ?? null,
        city: incoming.city ?? item.location?.city ?? null,
        province: incoming.province ?? item.location?.province ?? null,
        country: incoming.country ?? item.location?.country ?? null,
        coordinates: incoming.coordinates,
      };
      const resolved = await resolveCoordinates(merged);
      if (resolved) Object.assign(update, coordinateUpdate(resolved.point, resolved));
    }

    for (const [key, value] of Object.entries(fields)) {
      if ((key === "location" || key === "deliveryOptions") && value && typeof value === "object") {
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
          if (key === "location" && k === "coordinates" && v && typeof v === "object") {
            for (const [ck, cv] of Object.entries(v as Record<string, unknown>)) {
              update[`location.coordinates.${ck}`] = cv;
            }
          } else {
            update[`${key}.${k}`] = v;
          }
        }
      } else {
        update[key] = value;
      }
    }
    const updated = await itemRepo.updateById(itemId, update);

    /**
     * An edit can walk a listing into the suspicious band just as a creation can, so the same hook
     * runs here — otherwise the queue is one PUT away from being bypassed, which is the argument
     * the text filter and the prohibited-item check in this method are both already making.
     *
     * Only when the placement actually changed. The unique partial index is what stops an owner who
     * saves five times producing five identical tasks; this just avoids asking it to five times.
     */
    if (updated && replacement) {
      void listingReviewService.enqueueFromPlacement(updated, replacement).catch(() => {});
    }
    return updated!;
  }

  async deleteItem(itemId: string, ownerId: string): Promise<void> {
    const item = await itemRepo.findById(itemId);
    if (!item) throw new AppError("Item not found", HTTP_STATUS.NOT_FOUND);
    if (getOwnerId(item) !== ownerId)
      throw new AppError("Forbidden", HTTP_STATUS.FORBIDDEN);
    await itemRepo.deleteById(itemId);
  }

  async uploadItemPhotos(
    itemId: string,
    ownerId: string,
    files: Express.Multer.File[]
  ): Promise<IItem> {
    const item = await itemRepo.findById(itemId);
    if (!item) throw new AppError("Item not found", HTTP_STATUS.NOT_FOUND);
    if (getOwnerId(item) !== ownerId)
      throw new AppError("Forbidden", HTTP_STATUS.FORBIDDEN);
    if (item.photos.length + files.length > CONSTANTS.MAX_ITEM_PHOTOS) {
      throw new AppError(
        `Maximum ${CONSTANTS.MAX_ITEM_PHOTOS} photos allowed`,
        HTTP_STATUS.BAD_REQUEST
      );
    }
    const uploadedUrls = await Promise.all(
      files.map((f) => uploadToS3(f.buffer, f.mimetype, "item-photos"))
    );
    const updated = await itemRepo.updateById(itemId, {
      $push: { photos: { $each: uploadedUrls } },
    });
    return updated!;
  }

  async deleteItemPhoto(
    itemId: string,
    ownerId: string,
    photoUrl: string
  ): Promise<IItem> {
    const item = await itemRepo.findById(itemId);
    if (!item) throw new AppError("Item not found", HTTP_STATUS.NOT_FOUND);
    if (getOwnerId(item) !== ownerId)
      throw new AppError("Forbidden", HTTP_STATUS.FORBIDDEN);
    await deleteFromS3(photoUrl).catch(() => {});
    const updated = await itemRepo.updateById(itemId, {
      $pull: { photos: photoUrl },
    });
    return updated!;
  }

  async pauseListing(itemId: string, ownerId: string): Promise<IItem> {
    const item = await itemRepo.findById(itemId);
    if (!item) throw new AppError("Item not found", HTTP_STATUS.NOT_FOUND);
    if (getOwnerId(item) !== ownerId) throw new AppError("Forbidden", HTTP_STATUS.FORBIDDEN);
    if (item.isPaused) throw new AppError("Listing is already paused", HTTP_STATUS.BAD_REQUEST);
    return (await itemRepo.updateById(itemId, { isPaused: true }))!;
  }

  async resumeListing(itemId: string, ownerId: string): Promise<IItem> {
    const item = await itemRepo.findById(itemId);
    if (!item) throw new AppError("Item not found", HTTP_STATUS.NOT_FOUND);
    if (getOwnerId(item) !== ownerId) throw new AppError("Forbidden", HTTP_STATUS.FORBIDDEN);
    if (!item.isPaused) throw new AppError("Listing is not paused", HTTP_STATUS.BAD_REQUEST);
    return (await itemRepo.updateById(itemId, { isPaused: false }))!;
  }

  async updateAvailability(
    itemId: string,
    ownerId: string,
    data: { isAvailable?: boolean; blockedDates?: Date[]; availableFrom?: Date; availableTo?: Date }
  ): Promise<IItem> {
    const item = await itemRepo.findById(itemId);
    if (!item) throw new AppError("Item not found", HTTP_STATUS.NOT_FOUND);
    if (getOwnerId(item) !== ownerId)
      throw new AppError("Forbidden", HTTP_STATUS.FORBIDDEN);
    const updated = await itemRepo.updateById(itemId, {
      "availability.isAvailable": data.isAvailable ?? item.availability.isAvailable,
      "availability.blockedDates": data.blockedDates ?? item.availability.blockedDates,
      "availability.availableFrom": data.availableFrom ?? item.availability.availableFrom,
      "availability.availableTo": data.availableTo ?? item.availability.availableTo,
    });
    return updated!;
  }

  async updatePickupSchedule(itemId: string, ownerId: string, data: IWeeklySchedule): Promise<IItem> {
    const item = await itemRepo.findById(itemId);
    if (!item) throw new AppError("Item not found", HTTP_STATUS.NOT_FOUND);
    if (getOwnerId(item) !== ownerId) throw new AppError("Forbidden", HTTP_STATUS.FORBIDDEN);
    const updated = await itemRepo.updateById(itemId, { pickupSchedule: data });
    return updated!;
  }

  async updateDeliverySchedule(itemId: string, ownerId: string, data: IWeeklySchedule): Promise<IItem> {
    const item = await itemRepo.findById(itemId);
    if (!item) throw new AppError("Item not found", HTTP_STATUS.NOT_FOUND);
    if (getOwnerId(item) !== ownerId) throw new AppError("Forbidden", HTTP_STATUS.FORBIDDEN);
    const updated = await itemRepo.updateById(itemId, { deliverySchedule: data });
    return updated!;
  }

  getBoostConfig() {
    return {
      price: BOOST_PRICE_CAD,
      currency: "CAD",
      durationDays: BOOST_DURATION_DAYS,
      description: `Boost your listing for ${BOOST_DURATION_DAYS} days to appear at the top of search results and feed.`,
    };
  }

  async boostListing(itemId: string, ownerId: string): Promise<IItem> {
    const [item, user] = await Promise.all([
      itemRepo.findById(itemId),
      userRepo.findById(ownerId),
    ]);

    if (!item) throw new AppError("Item not found", HTTP_STATUS.NOT_FOUND);
    if (getOwnerId(item) !== ownerId) throw new AppError("Forbidden", HTTP_STATUS.FORBIDDEN);
    if (!item.isActive) throw new AppError("Cannot boost an inactive listing", HTTP_STATUS.BAD_REQUEST);
    if (item.isPaused) throw new AppError("Cannot boost a paused listing", HTTP_STATUS.BAD_REQUEST);

    if (!user) {
      throw new AppError("User not found", HTTP_STATUS.NOT_FOUND);
    }

    const boostExpiresAt = new Date();
    boostExpiresAt.setDate(boostExpiresAt.getDate() + BOOST_DURATION_DAYS);

    /**
     * **The credit is claimed atomically, and the claim is the check.** This used to read
     * `user.boostCredits < 1` and then `$inc: -1` as two operations, under a comment that claimed
     * it was atomic. It was not: two taps on a slow connection both passed the read, both
     * decremented, and a member with **one** credit boosted **two** listings — the balance going
     * to `-1` and the second boost being free. Same shape as the payment-creation race that the
     * unique partial index now covers.
     */
    const claimed = await userRepo.claimBoostCredit(ownerId);
    if (!claimed) {
      throw new AppError(
        "No boost credits available. Purchase a boost from the app to continue.",
        HTTP_STATUS.PAYMENT_REQUIRED
      );
    }

    try {
      const updated = await itemRepo.updateById(itemId, {
        isBoosted: true,
        boostedAt: new Date(),
        boostExpiresAt,
      });
      if (!updated) throw new AppError("Item not found", HTTP_STATUS.NOT_FOUND);
      return updated;
    } catch (err) {
      // The credit is spent the moment it is claimed, so a failed boost must give it back or the
      // member has paid for nothing. Refunding is best-effort: the boost failing is the error worth
      // reporting, and a failure here must not replace it with a less useful one.
      await userRepo.refundBoostCredit(ownerId).catch(() => {});
      throw err;
    }
  }

  /**
   * Suggests a classification for a free-text item title.
   *
   * Public and read-only: the owner types the title before anything is saved, and the Add Item
   * screen asks on each pause in typing.
   *
   * `ambiguous` is the field to respect. When it is true the suggestions are close together and the
   * client should show the choices rather than pre-selecting the first — the specification is
   * explicit that "Kärcher" should return reasonable options instead of one falsely certain answer.
   */
  async classifyTitle(title: string) {
    const result = await classify(title);
    return {
      suggestions: result.suggestions,
      ambiguous: result.ambiguous,
      unrecognised: result.unrecognised,
    };
  }

  /**
   * The whole catalogue tree, for the Add Item picker and the search filters.
   *
   * Inactive and merged nodes are left out: they exist so historical listings keep resolving, not
   * so anyone can pick them for something new.
   */
  async getCatalog() {
    const [categories, subcategories, itemTypes] = await Promise.all([
      CategoryModel.find({ active: true, mergedInto: null }).sort({ sortOrder: 1 }).lean(),
      SubcategoryModel.find({ active: true, mergedInto: null }).sort({ sortOrder: 1 }).lean(),
      ItemTypeModel.find({ active: true, mergedInto: null, eligibility: { $ne: "prohibited" } })
        .sort({ sortOrder: 1 })
        .lean(),
    ]);

    return categories.map((c) => ({
      slug: c.slug,
      nameEn: c.nameEn,
      nameFr: c.nameFr,
      subcategories: subcategories
        .filter((s) => s.category === c.slug)
        .map((s) => ({
          slug: s.slug,
          nameEn: s.nameEn,
          nameFr: s.nameFr,
          itemTypes: itemTypes
            .filter((t) => t.subcategory === s.slug)
            .map((t) => ({
              slug: t.slug,
              nameEn: t.nameEn,
              nameFr: t.nameFr,
              eligibility: t.eligibility,
              eligibilityNote: t.eligibilityNote,
            })),
        })),
    }));
  }

  getFormConfig() {
    const categories = Object.keys(CO2_BY_CATEGORY).map((cat) => ({
      id: cat,
      label: cat
        .split("_")
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" "),
    }));

    return {
      categories,
      conditions: [
        { id: "new", label: "New" },
        { id: "like_new", label: "Like New" },
        { id: "good", label: "Good" },
        { id: "fair", label: "Fair" },
      ],
      bookingTypes: [
        { id: "manual", label: "Request to Book", description: "You manually approve each booking request" },
        { id: "instant", label: "Instant Booking", description: "Bookings are automatically confirmed" },
      ],
      rentalOptions: {
        currencies: [{ id: "CAD", label: "Canadian Dollar (CAD)" }],
        minRentalDays: 1,
        maxRentalDays: 365,
      },
    };
  }
}