/**
 * Display labels for the API's own enums, in both languages.
 *
 * The catalogue's own names come from the database (`nameEn`/`nameFr`, seeded from the client's
 * workbook) — this file is only for the enums that are **not** catalogue nodes and therefore have
 * nowhere else to live. Today that is `item.condition`.
 *
 * ## Why these exist at all
 *
 * The app team's hand-off of 2026-12-18, section G: item responses carry raw slugs
 * (`condition: "good"`), so the app turns the slug into a label itself. That works in English by
 * accident — `like_new` → "Like new" — and produces nothing usable in French, which is the half the
 * client is paying for. Returning the label beside the slug makes the server the one source for it,
 * the same reason `GET /items/catalog` already returns `nameFr`.
 *
 * ## The French here is **ours**, not the client's
 *
 * `FRENCH_SOURCE` in `notifications.ts` exists for exactly this distinction and the same rule
 * applies: the client's *Atussa French UI Translations* supplies no condition vocabulary, so these
 * four strings were written here. They are ordinary product vocabulary rather than policy — unlike
 * the 11 catalogue nodes left with `nameFr: null`, which are mostly the restricted item types,
 * where inventing French would read as an approval nobody gave.
 *
 * `LABEL_FRENCH_SOURCE` records it so it does not quietly become permanent, and
 * `scripts/i18n-run.cjs` prints the ones still awaiting the client.
 */

import { Language } from "./index";

/** `item.condition` — the enum on `item.model.ts`, in listing order rather than alphabetically. */
export const CONDITION_LABELS: Record<string, Record<Language, string>> = {
  new: { en: "New", fr: "Neuf" },
  like_new: { en: "Like new", fr: "Comme neuf" },
  good: { en: "Good", fr: "Bon état" },
  fair: { en: "Fair", fr: "État acceptable" },
};

/** Which of the French strings above came from the client and which are ours. */
export const LABEL_FRENCH_SOURCE: Record<string, "client" | "ours"> = {
  "condition.new": "ours",
  "condition.like_new": "ours",
  "condition.good": "ours",
  "condition.fair": "ours",
};

/**
 * The label for an enum value, or `null` when there is none.
 *
 * **`null` rather than a prettified slug**, deliberately. A caller that receives `null` can fall
 * back to its own rendering and knows it is doing so; one that receives `"Like new"` built from the
 * slug cannot tell a real label from a guess, and in French a guess is simply wrong. The same rule
 * governs an unknown catalogue slug in `catalog-labels.helper.ts`.
 */
export const conditionLabel = (value: unknown, lang: Language): string | null => {
  if (typeof value !== "string") return null;
  const entry = CONDITION_LABELS[value];
  if (!entry) return null;
  return entry[lang] ?? entry.en;
};
