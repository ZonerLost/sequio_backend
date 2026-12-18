import { Document, Types } from "mongoose";

export interface IUser extends Document {
  _id: Types.ObjectId;
  email: string;
  password?: string;
  firstName: string;
  lastName: string;
  phone?: string;
  profilePhoto?: string;
  bio?: string;
  dateOfBirth?: Date;
  /** See the model: absent means the owner was never asked, not that they said no. */
  taxRegistration?: {
    isRegistered?: boolean;
    gstNumber?: string;
    qstNumber?: string;
    declaredAt?: Date;
    verifiedAt?: Date;
    verifiedBy?: Types.ObjectId;
    verificationNote?: string;
  };
  location?: {
    address?: string;
    city: string;
    province: string;
    country: string;
    coordinates?: {
      lat: number;
      lng: number;
    };
    /** Server-maintained GeoJSON mirror of `coordinates`, [lng, lat]. See location.helper.ts. */
    geo?: { type: "Point"; coordinates: number[] };
    /** Where the point came from. Server-maintained. */
    geoSource?: "client" | "geocoded";
    /** How exact the point is, in the geocoder's own words. Server-maintained. */
    geoPrecision?: string;
  };
  language: string;
  authProvider: "email" | "google" | "facebook" | "apple";
  googleId?: string;
  facebookId?: string;
  /**
   * Apple's stable per-user identifier (`sub` on the identity token).
   *
   * **This is the only durable key for an Apple account.** Apple lets a user hide their address
   * behind `@privaterelay.appleid.com`, so matching on email cannot recognise somebody who hid it
   * once and not another time — they would look like two people.
   */
  appleId?: string;
  isEmailVerified: boolean;
  isPhoneVerified: boolean;
  isIdentityVerified: boolean;
  identityDocument?: string;
  /** Stripe Identity status only — the document itself never reaches this database. */
  identityVerification?: {
    sessionId?: string;
    status?: "requires_input" | "processing" | "verified" | "canceled";
    verifiedAt?: Date;
    lastError?: string;
  };
  rentalHistory: Types.ObjectId[];
  lendingHistory: Types.ObjectId[];
  averageRating: number;
  totalReviews: number;
  role: "user" | "admin";
  isActive: boolean;
  isBanned: boolean;
  /** Set while the owner may not receive new bookings. A past date is not a suspension. */
  ownerSuspendedUntil?: Date;
  ownerSuspendedAt?: Date;
  /** Section 7.5: set while payouts are held over suspected fraud. Absent means not frozen. */
  payoutsFrozenAt?: Date;
  lastLoginAt?: Date;
  fcmToken?: string;
  /**
   * The renter's Stripe Customer id, which a saved card attaches to. An id and nothing else —
   * the card never reaches this database. Created lazily when a renter first saves one.
   */
  /**
   * Set when a renter has not returned an item (§3). A date, not a flag; absent means not blocked.
   * Separate from `isBanned`, which §7.4 made a recorded human decision — this is automatic and
   * reversible, and stops them renting rather than closing their account.
   */
  rentingBlockedSince?: Date;
  rentingBlockedReason?: string;
  stripeCustomerId?: string;
  /** Stripe Connect status. Holds no bank details — those stay with Stripe. */
  stripeAccount?: {
    id?: string;
    chargesEnabled?: boolean;
    payoutsEnabled?: boolean;
    detailsSubmitted?: boolean;
    requirementsDue?: string[];
    disabledReason?: string;
    country?: string;
    defaultCurrency?: string;
    bankLast4?: string;
    bankName?: string;
    syncedAt?: Date;
  };
  isOnline: boolean;
  lastSeenAt?: Date;
  boostCredits: number;
  blockedUsers: Types.ObjectId[];
  createdAt: Date;
  updatedAt: Date;
  comparePassword(candidatePassword: string): Promise<boolean>;
}

export interface IDaySlot {
  enabled: boolean;
  allDay: boolean;
  startTime?: string;
  endTime?: string;
}

export interface IWeeklySchedule {
  scheduleType: "recurring" | "specific_dates";
  recurringDays: {
    monday: IDaySlot;
    tuesday: IDaySlot;
    wednesday: IDaySlot;
    thursday: IDaySlot;
    friday: IDaySlot;
    saturday: IDaySlot;
    sunday: IDaySlot;
  };
  specificDates: Array<IDaySlot & { date: Date }>;
}

export interface IItem extends Document {
  _id: Types.ObjectId;
  owner: Types.ObjectId;
  title: string;
  description: string;
  category: string;
  /** Free text from the app, read by nothing. Not the taxonomy — see `taxonomy` below. */
  subCategory?: string;
  /** Where the listing sits in the November 2026 catalogue. Server-maintained; every field nullable. */
  taxonomy?: {
    category: string | null;
    subcategory: string | null;
    itemType: string | null;
    source: "owner" | "classified" | "legacy_map" | null;
    classifiedAt: Date | null;
  };
  photos: string[];
  dailyRate: number;
  weeklyRate?: number;
  monthlyRate?: number;
  depositAmount: number;
  minRentalDays: number;
  maxRentalDays?: number;
  /** Section 5.1: one item per listing, so this is pinned to 1 by the validator. */
  quantity: number;
  /** Section 5.1: how to use the item ("indoor use only"). Not a place for owner terms. */
  usageNotes?: string;
  currency: string;
  location: {
    address: string;
    city: string;
    province: string;
    country: string;
    coordinates: {
      lat: number;
      lng: number;
    };
    /** Server-maintained GeoJSON mirror of `coordinates`, [lng, lat]. See location.helper.ts. */
    geo?: { type: "Point"; coordinates: number[] };
    /** Where the point came from. Server-maintained. */
    geoSource?: "client" | "geocoded";
    /** How exact the point is, in the geocoder's own words. Server-maintained. */
    geoPrecision?: string;
    /** IANA override for the listing's local time zone; normally absent. See timezone.helper.ts. */
    timeZone?: string;
  };
  availability: {
    isAvailable: boolean;
    blockedDates: Date[];
    availableFrom?: Date;
    availableTo?: Date;
  };
  deliveryOptions: {
    pickup: boolean;
    delivery: boolean;
    deliveryRadius?: number;
    deliveryFee?: number;
    deliveryPricing?: Array<{ radius: number; fee: number }>;
  };
  bookingType: "manual" | "instant";
  pickupSchedule?: IWeeklySchedule;
  deliverySchedule?: IWeeklySchedule;
  isPaused: boolean;
  condition: "new" | "like_new" | "good" | "fair";
  isFeatured: boolean;
  featuredUntil?: Date;
  isBoosted: boolean;
  boostedAt?: Date;
  boostExpiresAt?: Date;
  averageRating: number;
  totalReviews: number;
  totalRentals: number;
  isActive: boolean;
  tags: string[];
  createdAt: Date;
  updatedAt: Date;
}

export interface Presence {
  isOnline: boolean;
  lastSeenAt: Date | null;
}

export interface IOtp extends Document {
  userId: Types.ObjectId;
  email?: string;
  phone?: string;
  otp: string;
  type: "email_verification" | "password_reset" | "phone_verification";
  expiresAt: Date;
  isUsed: boolean;
}

export interface IRefreshToken extends Document {
  userId: Types.ObjectId;
  token: string;
  expiresAt: Date;
  isRevoked: boolean;
  deviceInfo?: string;
}

export interface JwtPayload {
  userId: string;
  email: string;
  role: string;
}

export interface ApiResponse<T = unknown> {
  success: boolean;
  message: string;
  data?: T;
  errors?: unknown;
  pagination?: PaginationMeta;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNext: boolean;
  hasPrev: boolean;
}

export interface PaginationQuery {
  page?: number;
  limit?: number;
  sortBy?: string;
  sortOrder?: "asc" | "desc";
}