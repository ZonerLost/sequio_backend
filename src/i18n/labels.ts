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

/**
 * `booking.status` — the nine values in `BOOKING_STATUSES`.
 *
 * Section 6 of the app team's hand-off, 2026-12-18: *"the three newer booking statuses stay in
 * English in French because the client's catalogue has no wording for them yet."* Putting the
 * vocabulary here rather than in the app is what makes the client's eventual wording a **one-line
 * server change with no app release** — in the app it would be a store submission, and the same
 * strings would then exist in two places.
 *
 * ## `accepted` is "Confirmed", and this is the only place that says so
 *
 * The client's own documents call `accepted` "Confirmed" and renaming the database value would break
 * every deployed copy of the app and the admin panel, which filter on these strings. CLAUDE.md's
 * instruction has therefore always been *map it in the UI, never in the database* — and this table
 * **is** that mapping, done once on the server instead of once per client. The stored value is
 * untouched.
 *
 * ## The French is feminine because the subject always is
 *
 * « la réservation ». So « Confirmée », « Annulée », « Refusée », « Terminée », « Prête ». A
 * masculine set would be wrong in every sentence these appear in, and wrong in a way an English
 * reader cannot see — the same trap as the `votre`/`ton` agreement work in `notifications.ts`.
 */
export const BOOKING_STATUS_LABELS: Record<string, Record<Language, string>> = {
  pending: { en: "Pending", fr: "En attente" },
  accepted: { en: "Confirmed", fr: "Confirmée" },
  ready_for_handover: { en: "Ready for handover", fr: "Prête pour la remise" },
  active: { en: "In progress", fr: "En cours" },
  awaiting_return: { en: "Awaiting return", fr: "En attente du retour" },
  returned_awaiting_inspection: {
    en: "Returned, awaiting inspection",
    fr: "Retournée, en attente d'inspection",
  },
  completed: { en: "Completed", fr: "Terminée" },
  declined: { en: "Declined", fr: "Refusée" },
  cancelled: { en: "Cancelled", fr: "Annulée" },
};

/**
 * **`paymentStatus` is deliberately not labelled here, and that is a design decision rather than an
 * omission.** Several of its values mean different things to the two parties: `payout_pending` reads
 * as "Paid" to the renter who paid and as "Payout pending" to the owner waiting for the money, and
 * `paid_out` is "Paid" to a renter who will never care that a transfer happened. One label cannot
 * serve both, and a single wrong-for-one-party string is worse than letting each client phrase it
 * for the audience whose screen it is on. If this is ever added it needs an audience argument, not
 * just a table.
 */

/** Which of the French strings above came from the client and which are ours. */
export const LABEL_FRENCH_SOURCE: Record<string, "client" | "ours"> = {
  "condition.new": "ours",
  "condition.like_new": "ours",
  "condition.good": "ours",
  "condition.fair": "ours",
  "bookingStatus.pending": "ours",
  "bookingStatus.accepted": "ours",
  "bookingStatus.ready_for_handover": "ours",
  "bookingStatus.active": "ours",
  "bookingStatus.awaiting_return": "ours",
  "bookingStatus.returned_awaiting_inspection": "ours",
  "bookingStatus.completed": "ours",
  "bookingStatus.declined": "ours",
  "bookingStatus.cancelled": "ours",
};

/** One booking status label, or `null` for a value this table does not know. */
export const bookingStatusLabel = (value: unknown, lang: Language): string | null => {
  if (typeof value !== "string") return null;
  const entry = BOOKING_STATUS_LABELS[value];
  if (!entry) return null;
  return entry[lang] ?? entry.en;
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
