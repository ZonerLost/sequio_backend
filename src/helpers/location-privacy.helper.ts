/**
 * Who may see a listing's exact address — section 5.4 of the client's November 23–24 brief.
 *
 * > *"Before the booking is confirmed: show only the area on the map (not the exact address).
 * > After it is confirmed: show the exact pickup address to the renter."*
 *
 * The rule exists because a listing is a public page describing something valuable, often in
 * somebody's home or garage. Publishing the civic address of every drill in Montreal is an
 * invitation, and it is the kind of thing that cannot be withdrawn once indexed.
 *
 * ### Hiding the address is not enough on its own
 *
 * A listing that hides `address` but returns `coordinates` to five decimal places has not hidden
 * anything — the pin is the address. So a masked location is **both** stripped of the address text
 * **and** rounded, and it says so: `approximate: true` with a radius, so the app draws a circle
 * rather than a pin that is quietly wrong. A map pin that looks exact and is 800 m out is worse
 * than an honest circle.
 *
 * `MASK_DECIMALS = 2` is about 1.1 km of latitude — a neighbourhood. Three decimals (~110 m) is a
 * building, which is the thing being hidden.
 *
 * ### Who is entitled
 *
 * The owner, an administrator, and a renter whose booking on that listing has reached `accepted`.
 * A `pending` booking is a *request*, not a confirmation, and the client's wording is explicit —
 * so a request that is later declined never reveals anything. A cancelled booking takes the
 * address away again, which is the same reason.
 */
import { BookingModel, BookingStatus } from "../models/booking.model";

/** How many decimal places a masked coordinate keeps. Two is ~1.1 km. */
const MASK_DECIMALS = 2;

/** The circle the app should draw, in metres. Honest about what the rounding leaves. */
export const APPROXIMATE_RADIUS_M = 1200;

/**
 * Booking statuses that entitle the renter to the exact address.
 *
 * `pending` and `declined` are absent on purpose — see above. `completed` is present because the
 * renter has already been there, and removing it would break the address on a past booking they
 * are perfectly entitled to look back at. `cancelled` is absent: that rental is not happening.
 */
export const ADDRESS_VISIBLE_STATUSES: BookingStatus[] = [
  "accepted",
  "ready_for_handover",
  "active",
  "awaiting_return",
  "returned_awaiting_inspection",
  "completed",
];

const round = (n: number): number => {
  const f = 10 ** MASK_DECIMALS;
  return Math.round(n * f) / f;
};

interface MaskableLocation {
  address?: string | null;
  city?: string | null;
  province?: string | null;
  country?: string | null;
  coordinates?: { lat?: number | null; lng?: number | null } | null;
  geo?: unknown;
  [key: string]: unknown;
}

/**
 * The public view of a location: no address line, a rounded point, and a flag saying so.
 *
 * `geo` is dropped rather than rounded. It is the indexed GeoJSON copy, it exists for the server's
 * own radius queries, and no client reads it — returning a precise one beside a rounded
 * `coordinates` would hand back exactly what the rounding removed.
 */
export const maskLocation = (location: MaskableLocation | null | undefined): MaskableLocation => {
  if (!location) return { approximate: true, approximateRadiusM: APPROXIMATE_RADIUS_M };

  const { address: _address, geo: _geo, coordinates, ...rest } = location;
  const lat = coordinates?.lat;
  const lng = coordinates?.lng;

  return {
    ...rest,
    ...(typeof lat === "number" && typeof lng === "number"
      ? { coordinates: { lat: round(lat), lng: round(lng) } }
      : {}),
    approximate: true,
    approximateRadiusM: APPROXIMATE_RADIUS_M,
  };
};

/**
 * An item-shaped object: a mongoose document, a `.lean()` result or an `attachDistance()` plain
 * object. Deliberately **no index signature** — `IItem` has none, and requiring one here would
 * refuse the very documents this is for.
 */
interface MaskableItem {
  _id?: unknown;
  owner?: unknown;
  location?: unknown;
  toObject?: () => Record<string, unknown>;
}

const idOf = (value: unknown): string => {
  if (!value) return "";
  if (typeof value === "string") return value;
  const asRecord = value as { _id?: unknown };
  return asRecord._id ? String(asRecord._id) : String(value);
};

export interface LocationViewer {
  userId?: string | null;
  role?: string | null;
  /** Item ids this viewer holds a confirmed booking on. Empty for an anonymous caller. */
  entitledItemIds?: Set<string>;
}

/**
 * The listings this person holds a confirmed booking on.
 *
 * **One query for a whole page**, not one per row. A list of twenty items would otherwise be
 * twenty round trips to answer a question that is the same for all of them, and browse is the
 * hottest path in the API. Returns an empty set for an anonymous caller without touching Mongo.
 */
export const entitledItemIdsFor = async (userId?: string | null): Promise<Set<string>> => {
  if (!userId) return new Set();
  const rows = await BookingModel.find({
    renter: userId,
    status: { $in: ADDRESS_VISIBLE_STATUSES },
  })
    .select("item")
    .lean();
  return new Set(rows.map((row) => idOf((row as { item: unknown }).item)));
};

/**
 * The viewer for one request, with their entitlements already loaded.
 *
 * Call once per request and pass it down; `withLocationPrivacy` must stay synchronous so it can be
 * used inside a `.map()` over a page of results.
 */
export const viewerFor = async (user?: {
  userId?: string;
  role?: string;
}): Promise<LocationViewer> => ({
  userId: user?.userId ?? null,
  role: user?.role ?? null,
  entitledItemIds: await entitledItemIdsFor(user?.userId),
});

/** Whether this viewer may see this listing's exact address. */
export const maySeeExactAddress = (item: MaskableItem, viewer: LocationViewer): boolean => {
  if (!viewer.userId) return false;
  if (viewer.role === "admin") return true;
  if (idOf(item.owner) === viewer.userId) return true;
  return viewer.entitledItemIds?.has(idOf(item._id)) ?? false;
};

/**
 * Returns the item with its location masked unless the viewer is entitled.
 *
 * **Always returns a plain object**, like `attachDistance()` does, because masking a mongoose
 * document in place would write the rounded point back on the next `.save()`. Nothing downstream
 * may treat the result as a document.
 */
export const withLocationPrivacy = (
  item: MaskableItem,
  viewer: LocationViewer
): Record<string, unknown> => {
  const plain = (typeof item.toObject === "function" ? item.toObject() : { ...item }) as Record<
    string,
    unknown
  >;
  if (maySeeExactAddress(item, viewer)) return plain;
  return { ...plain, location: maskLocation(plain.location as MaskableLocation) };
};

/** The list form. */
export const withLocationPrivacyAll = (
  items: MaskableItem[],
  viewer: LocationViewer
): Record<string, unknown>[] => items.map((item) => withLocationPrivacy(item, viewer));
