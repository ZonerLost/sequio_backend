import mongoose, { Schema } from "mongoose";
import { IItem } from "../types";

const daySlotSchema = {
  enabled: { type: Boolean, default: false },
  allDay: { type: Boolean, default: false },
  startTime: { type: String },
  endTime: { type: String },
};

const weeklyScheduleSchema = {
  scheduleType: { type: String, enum: ["recurring", "specific_dates"], default: "recurring" },
  recurringDays: {
    monday: daySlotSchema,
    tuesday: daySlotSchema,
    wednesday: daySlotSchema,
    thursday: daySlotSchema,
    friday: daySlotSchema,
    saturday: daySlotSchema,
    sunday: daySlotSchema,
  },
  specificDates: [
    {
      date: { type: Date },
      enabled: { type: Boolean, default: false },
      allDay: { type: Boolean, default: false },
      startTime: { type: String },
      endTime: { type: String },
    },
  ],
};

const ItemSchema = new Schema<IItem>(
  {
    owner: { type: Schema.Types.ObjectId, ref: "User", required: true },
    title: { type: String, required: true, trim: true },
    description: { type: String, required: true, trim: true },
    category: { type: String, required: true },
    /**
     * Free text, written by the app, read by nothing. Predates the catalogue and is kept so the
     * eight listings that have one do not lose it. **Not** the taxonomy — note the capital C, and
     * see `taxonomy.subcategory` below, which is a slug from a controlled vocabulary.
     */
    subCategory: { type: String },
    /**
     * Where this listing sits in the November 2026 catalogue.
     *
     * Nested rather than three top-level fields on purpose: a flat `subcategory` living next to the
     * free-text `subCategory` above, differing only in one capital letter, is a trap that would
     * mis-assign something eventually, compile cleanly and never be noticed.
     *
     * Every field is nullable. A listing whose legacy category was `other` has no honest place in
     * the new tree, and nulls say so — unlike a plausible-looking guess, which reads exactly like a
     * choice someone made. `source` records who decided: the owner, the legacy map, or the
     * classifier. Maintained only by `placeInTaxonomy()` in catalog-mapping.helper.ts.
     */
    taxonomy: {
      category: { type: String, default: null },
      subcategory: { type: String, default: null },
      itemType: { type: String, default: null },
      // `admin` is written only by the listing review queue, when a moderator files a listing the
      // classifier and the legacy map both left unplaced.
      source: { type: String, enum: ["owner", "classified", "legacy_map", "admin"], default: null },
      classifiedAt: { type: Date, default: null },
    },
    photos: [{ type: String }],
    dailyRate: { type: Number, required: true, min: 0 },
    weeklyRate: { type: Number, min: 0 },
    monthlyRate: { type: Number, min: 0 },
    depositAmount: { type: Number, default: 0, min: 0 },
    minRentalDays: { type: Number, default: 1, min: 1 },
    maxRentalDays: { type: Number },
    /**
     * Section 5.1: **one item per listing.** Kept at 1 by the validator rather than removed — it
     * is stored on existing documents, nothing reads it, and dropping a field from the schema
     * makes the data unreadable rather than absent.
     */
    quantity: { type: Number, default: 1, min: 1, max: 1 },
    /**
     * Section 5.1: *"The owner can write how to use the item (example: 'indoor use only')."*
     *
     * A field of its own rather than more description, because the same section forbids the owner
     * writing their own money, deposit, cancellation or damage terms — and separating "how to use
     * it" from "what I will charge you" is what makes that line enforceable rather than a request.
     * Both fields are checked; this one exists so there is somewhere legitimate to put the
     * guidance the client wants owners to give.
     */
    usageNotes: { type: String, trim: true, maxlength: 1000 },
    currency: { type: String, default: "CAD" },
    location: {
      address: { type: String },
      city: { type: String, required: true },
      province: { type: String, required: true },
      country: { type: String, default: "Canada" },
      coordinates: {
        lat: { type: Number },
        lng: { type: Number },
      },
      /**
       * The same point in GeoJSON, for indexed geospatial queries. Server-maintained: it is kept
       * in step with `coordinates` by `applyCoordinates()` in location.helper.ts, and no Joi
       * validator accepts it, so a client cannot write one that disagrees.
       *
       * Order is [lng, lat] — GeoJSON's order, the reverse of everything else here.
       */
      geo: {
        type: {
          type: String,
          enum: ["Point"],
        },
        coordinates: {
          type: [Number],
        },
      },
      /**
       * Where the point came from: `client` when the device or the owner supplied it, `geocoded`
       * when the server derived it from the address text. Server-maintained, like `geo`.
       */
      geoSource: {
        type: String,
        enum: ["client", "geocoded"],
      },
      /**
       * How exact the point is, in the geocoder's own words — `city`, `village`, `address`,
       * `building`. A client should draw a circle for a city and a pin for an address.
       */
      geoPrecision: { type: String },
      /**
       * An **override** for the listing's local time zone, as an IANA name.
       *
       * Normally absent, and normally should be: `timeZoneFor()` derives the zone from the
       * coordinates on every read, so there is nothing to backfill and nothing to go stale when an
       * owner edits their address. This field exists because the derivation is a longitude band
       * rather than the IANA shapefile, so a listing close to a zone boundary can be an hour out —
       * and an hour matters when the 48-hour cancellation window is measured against it.
       *
       * Set it and it wins. An unrecognised value is ignored with a warning rather than honoured,
       * because a typo here would otherwise move every cancellation deadline on the listing.
       */
      timeZone: { type: String },
    },
    availability: {
      isAvailable: { type: Boolean, default: true },
      blockedDates: [{ type: Date }],
      availableFrom: { type: Date },
      availableTo: { type: Date },
    },
    deliveryOptions: {
      pickup: { type: Boolean, default: true },
      delivery: { type: Boolean, default: false },
      deliveryRadius: { type: Number },
      deliveryFee: { type: Number, default: 0 },
      deliveryPricing: [
        {
          radius: { type: Number },
          fee: { type: Number },
        },
      ],
    },
    bookingType: { type: String, enum: ["manual", "instant"], default: "manual" },
    pickupSchedule: weeklyScheduleSchema,
    deliverySchedule: weeklyScheduleSchema,
    isPaused: { type: Boolean, default: false },
    condition: {
      type: String,
      enum: ["new", "like_new", "good", "fair"],
      required: true,
    },
    isFeatured: { type: Boolean, default: false },
    featuredUntil: { type: Date },
    isBoosted: { type: Boolean, default: false },
    boostedAt: { type: Date },
    boostExpiresAt: { type: Date },
    averageRating: { type: Number, default: 0 },
    totalReviews: { type: Number, default: 0 },
    totalRentals: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
    tags: [{ type: String }],
  },
  { timestamps: true }
);

ItemSchema.index({ owner: 1 });
ItemSchema.index({ category: 1 });
// The three taxonomy levels a search can filter on. Sparse: nothing created before November 2026
// has them, and an index entry for 28 nulls is of no use to anyone.
ItemSchema.index({ "taxonomy.category": 1 }, { sparse: true });
ItemSchema.index({ "taxonomy.subcategory": 1 }, { sparse: true });
ItemSchema.index({ "taxonomy.itemType": 1 }, { sparse: true });
ItemSchema.index({ "location.city": 1 });
// Sparse: most listings have no coordinates yet, and a 2dsphere index rejects a document whose point
// is present but malformed — sparse keeps un-geocoded listings out of it entirely.
ItemSchema.index({ "location.geo": "2dsphere" }, { sparse: true });
ItemSchema.index({ isFeatured: 1, isActive: 1 });
ItemSchema.index({ isBoosted: 1, boostExpiresAt: 1 });
ItemSchema.index({ title: "text", description: "text", tags: "text" });

export const ItemModel = mongoose.model<IItem>("Item", ItemSchema);