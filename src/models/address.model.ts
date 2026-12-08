import mongoose, { Schema, Document } from "mongoose";

export interface IAddress extends Document {
  _id: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  label: string;
  addressLine: string;
  city: string;
  province: string;
  country: string;
  postalCode?: string;
  coordinates?: { lat: number; lng: number };
  isDefault: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const AddressSchema = new Schema<IAddress>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    label: { type: String, required: true, trim: true, maxlength: 50 },
    addressLine: { type: String, required: true, trim: true },
    city: { type: String, required: true, trim: true },
    province: { type: String, required: true, trim: true },
    country: { type: String, default: "Canada", trim: true },
    postalCode: { type: String, trim: true },
    coordinates: {
      lat: { type: Number },
      lng: { type: Number },
    },
    isDefault: { type: Boolean, default: false },
  },
  { timestamps: true }
);

AddressSchema.index({ userId: 1, createdAt: -1 });
AddressSchema.index({ userId: 1, isDefault: 1 });

/**
 * **At most one default address per member, enforced by the database.**
 *
 * `setDefault` used to clear every address and then set one, as two operations. Two of those
 * interleaved leave two defaults — or, with the order reversed, none — and no ordering of two
 * separate writes avoids both. `addAddress` had the same shape: it counted the member's addresses
 * and then created one flagged default if the count was zero, so two concurrent first-adds both saw
 * zero and both became the default.
 *
 * A transaction would work here, unlike in `createBooking` where the racers insert *different*
 * documents and never conflict. But the constraint is expressible as an index, and an index holds
 * against every writer forever — including a script, a migration, or a future call site that does
 * not know the rule. The service catches E11000 from this and retries.
 *
 * Partial on `isDefault: true`, so the many non-default addresses are not part of the key. Verified
 * safe against production before it was added: 13 addresses, 10 defaults, **0 members with more
 * than one** and 0 with none, so index creation cannot fail on existing data.
 */
AddressSchema.index(
  { userId: 1 },
  { unique: true, partialFilterExpression: { isDefault: true } }
);

export const AddressModel = mongoose.model<IAddress>("Address", AddressSchema);
