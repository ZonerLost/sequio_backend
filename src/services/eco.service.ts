import { EcoRepository } from "../repository/eco.repository";
import { BookingModel } from "../models/booking.model";
import { ItemModel } from "../models/item.model";
import {
  calculateCO2Saved,
  co2ToKmEquivalent,
  CO2_BY_CATEGORY,
} from "../models/eco.model";
import { AppError } from "../middleware/error.middleware";
import { HTTP_STATUS } from "../config/constants";
import mongoose from "mongoose";
import { DEFAULT_LANGUAGE, type Language } from "../i18n";

const ecoRepo = new EcoRepository();

/**
 * The four badge tiers, in both languages.
 *
 * The French is the client's own, from section 13 of their localization document. Their note there
 * is worth keeping in view: badge names should be localized **unless** they become officially
 * approved programme names, in which case these revert to being proper nouns and stop being
 * translated. `id` is what anything should key off — never the label (the catalogue's rule about
 * never using a translated string as an identifier applies here too).
 */
const BADGES = [
  { id: "eco_starter", label: { en: "Eco Starter", fr: "Éco-débutant" }, minCO2: 0 },
  { id: "green_achiever", label: { en: "Green Achiever", fr: "Éco-engagé" }, minCO2: 50 },
  { id: "planet_hero", label: { en: "Planet Hero", fr: "Héros de la planète" }, minCO2: 200 },
  { id: "impact_legend", label: { en: "Impact Legend", fr: "Légende de l'impact" }, minCO2: 500 },
] as const;

/** The response shape is unchanged — `label` is still one string, now in the reader's language. */
const badgeFor = (tier: (typeof BADGES)[number], lang: Language) => ({
  id: tier.id,
  label: tier.label[lang],
  minCO2: tier.minCO2,
});

function getBadge(totalCO2: number) {
  return [...BADGES].reverse().find((b) => totalCO2 >= b.minCO2) ?? BADGES[0];
}

/** "12 km by car" / "12 km en voiture" — the client's wording for the dashboard, section 13. */
const equivalenceLabel = (km: number, lang: Language): string =>
  lang === "fr" ? `${km} km en voiture` : `${km} km by car`;

export class EcoService {
  // itemId passed explicitly to avoid populated object issue
  async recordEcoImpact(bookingId: string, itemId?: string): Promise<void> {
    const already = await ecoRepo.existsByBooking(bookingId);
    if (already) return;

    const booking = await BookingModel.findById(bookingId);
    if (!booking) return;

    // Use passed itemId or fallback to raw booking.item
    const resolvedItemId = itemId ?? booking.item.toString();
    const item = await ItemModel.findById(resolvedItemId);
    if (!item) return;

    const co2SavedKg = calculateCO2Saved(item.category);
    const kmEquivalent = co2ToKmEquivalent(co2SavedKg);

    await ecoRepo.create({
      user: booking.renter,
      booking: new mongoose.Types.ObjectId(bookingId),
      item: item._id,
      category: item.category,
      co2SavedKg,
      kmEquivalent,
      city: item.location.city,
      province: item.location.province,
    });
  }

  async getMyImpact(
    userId: string,
    period?: "month" | "year",
    lang: Language = DEFAULT_LANGUAGE
  ) {
    const [lifetime, periodStats] = await Promise.all([
      ecoRepo.getUserImpact(userId),
      period ? ecoRepo.getUserImpact(userId, period) : null,
    ]);

    const badge = getBadge(lifetime.totalCO2);
    const nextBadge = BADGES.find((b) => b.minCO2 > lifetime.totalCO2);

    return {
      lifetime: {
        ...lifetime,
        equivalence: equivalenceLabel(lifetime.totalKm, lang),
      },
      ...(periodStats && {
        period: {
          type: period,
          ...periodStats,
          equivalence: equivalenceLabel(periodStats.totalKm, lang),
        },
      }),
      badge: badgeFor(badge, lang),
      nextBadge: nextBadge
        ? {
            ...badgeFor(nextBadge, lang),
            co2Remaining: parseFloat(
              (nextBadge.minCO2 - lifetime.totalCO2).toFixed(2)
            ),
          }
        : null,
    };
  }

  async getBookingImpact(bookingId: string, userId: string) {
    const booking = await BookingModel.findOne({
      _id: bookingId,
      $or: [{ renter: userId }, { owner: userId }],
    });
    if (!booking) throw new AppError("Booking not found", HTTP_STATUS.NOT_FOUND);

    const impact = await ecoRepo.findByBooking(bookingId);
    if (!impact) {
      throw new AppError(
        "No eco impact recorded for this booking yet",
        HTTP_STATUS.NOT_FOUND
      );
    }

    return {
      ...impact.toObject(),
      message: `By renting this item, you saved ${impact.co2SavedKg} kg of CO₂, equivalent to ${impact.kmEquivalent} km by car`,
    };
  }

  async getUserLeaderboard(limit = 10) {
    return ecoRepo.getUserLeaderboard(limit);
  }

  async getCityLeaderboard(limit = 10) {
    return ecoRepo.getCityLeaderboard(limit);
  }

  getCategories() {
    return Object.entries(CO2_BY_CATEGORY).map(([category, co2Kg]) => ({
      category,
      co2SavedKg: co2Kg,
      kmEquivalent: co2ToKmEquivalent(co2Kg),
      description: `Renting saves ${co2Kg} kg CO₂ (= ${co2ToKmEquivalent(co2Kg)} km by car)`,
    }));
  }
}