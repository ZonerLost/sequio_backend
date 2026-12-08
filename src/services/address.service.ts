import { AddressRepository } from "../repository/address.repository";
import { IAddress } from "../models/address.model";
import { AppError } from "../middleware/error.middleware";
import { HTTP_STATUS } from "../config/constants";

const MAX_ADDRESSES_PER_USER = 10;

const addressRepo = new AddressRepository();

export class AddressService {
  async addAddress(userId: string, data: Partial<IAddress>): Promise<IAddress> {
    const count = await addressRepo.countByUser(userId);
    if (count >= MAX_ADDRESSES_PER_USER) {
      throw new AppError(
        `Maximum ${MAX_ADDRESSES_PER_USER} addresses allowed`,
        HTTP_STATUS.BAD_REQUEST
      );
    }

    /**
     * The first address a member adds becomes their default — but the claim goes through the
     * unique index rather than through this count, because two addresses added at once both see
     * `count === 0`. If somebody else got there first the address is still created, just not as
     * the default.
     */
    const address = await addressRepo.createClaimingDefault(
      { ...data, userId: userId as unknown as IAddress["userId"] },
      count === 0
    );

    return address;
  }

  async getAddresses(userId: string): Promise<IAddress[]> {
    return addressRepo.findByUser(userId);
  }

  async setDefaultAddress(userId: string, addressId: string): Promise<IAddress> {
    const address = await addressRepo.findById(addressId);
    if (!address) throw new AppError("Address not found", HTTP_STATUS.NOT_FOUND);
    if (address.userId.toString() !== userId)
      throw new AppError("Forbidden", HTTP_STATUS.FORBIDDEN);

    /**
     * Retried, because the unique index refuses a second default rather than silently allowing
     * one. A loser here has already cleared the other addresses, so the next attempt finds the
     * slot free — two tries is enough for two racers and three covers a pile-up. Exhausting them
     * means something is genuinely wrong, and a 409 is more honest than a default that did not
     * change while the response said it did.
     */
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (await addressRepo.setDefault(userId, addressId)) {
        return (await addressRepo.findById(addressId))!;
      }
    }
    throw new AppError(
      "Could not set the default address, please try again.",
      HTTP_STATUS.CONFLICT
    );
  }

  async deleteAddress(userId: string, addressId: string): Promise<void> {
    const address = await addressRepo.findById(addressId);
    if (!address) throw new AppError("Address not found", HTTP_STATUS.NOT_FOUND);
    if (address.userId.toString() !== userId)
      throw new AppError("Forbidden", HTTP_STATUS.FORBIDDEN);

    await addressRepo.deleteById(addressId);

    // If the deleted address was the default, promote the most recently created remaining one.
    // Best-effort: the address is already gone, and leaving a member with no default is a smaller
    // problem than failing a delete that has happened. The index makes a double-promotion
    // impossible, so an unlucky interleave here loses the promotion rather than duplicating it.
    if (address.isDefault) {
      const remaining = await addressRepo.findByUser(userId);
      if (remaining.length > 0) {
        await addressRepo.setDefault(userId, remaining[0]._id.toString());
      }
    }
  }
}
