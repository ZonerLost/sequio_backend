import { AddressModel, IAddress } from "../models/address.model";

export class AddressRepository {
  async create(data: Partial<IAddress>): Promise<IAddress> {
    return AddressModel.create(data);
  }

  async findByUser(userId: string): Promise<IAddress[]> {
    return AddressModel.find({ userId }).sort({ isDefault: -1, createdAt: -1 }).exec();
  }

  async findById(id: string): Promise<IAddress | null> {
    return AddressModel.findById(id).exec();
  }

  async findDefault(userId: string): Promise<IAddress | null> {
    return AddressModel.findOne({ userId, isDefault: true }).exec();
  }

  /**
   * Makes one address the member's default, and no other.
   *
   * **Clear first, then set** — that order matters and is not interchangeable. Setting first would
   * collide with the existing default on the unique partial index and fail every time; clearing
   * first means the index is never asked to hold two trues at once.
   *
   * The window between the two writes is the race the index exists to close. If another request
   * sets a different default in that gap, the `set` here answers E11000 and the caller retries
   * from the top — by which point the clear has already run, so the retry succeeds. Returns false
   * rather than throwing so the service owns the retry policy.
   */
  async setDefault(userId: string, addressId: string): Promise<boolean> {
    await AddressModel.updateMany(
      { userId, _id: { $ne: addressId }, isDefault: true },
      { isDefault: false }
    );
    try {
      await AddressModel.updateOne({ _id: addressId, userId }, { isDefault: true });
      return true;
    } catch (err: any) {
      if (err?.code === 11000) return false;
      throw err;
    }
  }

  /**
   * Creates an address, claiming the default slot only if nobody holds it.
   *
   * `addAddress` used to count first and set `isDefault: count === 0`, so two concurrent first
   * addresses both counted zero and both claimed it. Here the unique index refuses the second and
   * the address is created as an ordinary one instead — the member still gets both addresses, and
   * exactly one of them is the default.
   */
  async createClaimingDefault(data: Partial<IAddress>, wantDefault: boolean): Promise<IAddress> {
    if (!wantDefault) return AddressModel.create({ ...data, isDefault: false });
    try {
      return await AddressModel.create({ ...data, isDefault: true });
    } catch (err: any) {
      if (err?.code === 11000) return AddressModel.create({ ...data, isDefault: false });
      throw err;
    }
  }

  async deleteById(id: string): Promise<void> {
    await AddressModel.findByIdAndDelete(id);
  }

  async countByUser(userId: string): Promise<number> {
    return AddressModel.countDocuments({ userId });
  }
}
