/**
 * Localization for everything this server writes for a human to read.
 *
 * The app owns its own screen strings — the client supplied those separately, and they are the
 * app developer's catalogue. What lives here is only the text the **backend** produces, which the
 * app cannot translate because it never sees it in English: notification titles and bodies (a push
 * is rendered by the operating system, not by our code), and the handful of display labels the API
 * returns ready-made, such as the eco badge tiers.
 *
 * Three rules this module exists to keep:
 *
 * 1. **A notification is rendered in the recipient's language, not the sender's.** The language
 *    comes from `User.language` on the person being notified. A French renter is told a booking was
 *    accepted in French even though the owner who accepted it reads English.
 * 2. **Formatting is locale-aware, not string concatenation.** The client's localization rules
 *    (section 27) require `200,00 $` and `8 octobre 2026` in French. `Intl` produces exactly those
 *    from Node's full ICU, so there is no table of month names here and no new dependency.
 * 3. **Nothing here may throw.** A missing parameter leaves its placeholder visible rather than
 *    breaking the notification — a slightly wrong message beats a booking flow that fails because
 *    somebody renamed a variable.
 *
 * `SUPPORTED_LANGUAGES` in `config/constants.ts` is the single list of what we actually ship. It is
 * `["en", "fr"]`, and it must stay that way until somebody has really translated a third language:
 * advertising one we cannot produce is how `GET /languages` ended up offering fifteen.
 */
import type { Request } from "express";

import { SUPPORTED_LANGUAGES } from "../config/constants";

export type Language = (typeof SUPPORTED_LANGUAGES)[number];

export const DEFAULT_LANGUAGE: Language = "en";

/** The locale each language is formatted in. Canadian French and Canadian English, per section 27. */
const LOCALE: Record<Language, string> = {
  en: "en-CA",
  fr: "fr-CA",
};

const isLanguage = (value: string): value is Language =>
  (SUPPORTED_LANGUAGES as readonly string[]).includes(value);

/**
 * Narrows anything — a stored field, a query parameter, a header fragment — to a language we ship.
 *
 * Accepts a region subtag, so `fr-CA`, `fr_CA` and `FR` all resolve to `fr`. Anything unsupported
 * resolves to English rather than failing: a user whose profile says `es` (which the API used to
 * accept, because the validator took any string) must still be able to read their notifications.
 */
export const resolveLanguage = (value: unknown): Language => {
  if (typeof value !== "string") return DEFAULT_LANGUAGE;
  const base = value.trim().toLowerCase().replace("_", "-").split("-")[0];
  return base && isLanguage(base) ? base : DEFAULT_LANGUAGE;
};

/**
 * The language for one request, for endpoints that return a ready-made label.
 *
 * Checked in order: an explicit `?lang=`, then `Accept-Language`, then English. The stored
 * `User.language` is deliberately **not** consulted here — the app lets someone switch language
 * from the settings screen and expects the next screen to be in it, before any profile write has
 * been confirmed. Stored preference is what notifications use, because there is no request to read
 * a header from when a scheduler job sends one.
 */
export const requestLanguage = (req: Request): Language => {
  // An explicit `?lang=` wins, including `?lang=en`. An unrecognised one falls through to the
  // header rather than forcing English — `?lang=es` from a stale build should not override a phone
  // that is asking for French.
  const query = req.query?.lang;
  if (typeof query === "string") {
    const base = query.trim().toLowerCase().replace("_", "-").split("-")[0];
    if (base && isLanguage(base)) return base;
  }

  const header = req.headers?.["accept-language"];
  if (typeof header === "string") {
    // "fr-CA,fr;q=0.9,en;q=0.8" — take the first tag we actually ship, in the order offered.
    for (const part of header.split(",")) {
      const tag = part.split(";")[0]?.trim();
      if (!tag) continue;
      const base = tag.toLowerCase().split("-")[0];
      if (base && isLanguage(base)) return base;
    }
  }

  return DEFAULT_LANGUAGE;
};

/**
 * Money, from integer cents, in the reader's locale.
 *
 * French Canadian puts the symbol last: `200,00 $`. The space before the `$` is a **non-breaking**
 * space (U+00A0) that ICU inserts — correct typography, and the reason a test comparing against a
 * plain `"200,00 $"` typed on a keyboard fails for no visible reason. Compare with
 * `formatMoney(...)` or normalize both sides before asserting.
 */
export const formatMoney = (cents: number, lang: Language): string => {
  const amount = (Number.isFinite(cents) ? cents : 0) / 100;
  try {
    return new Intl.NumberFormat(LOCALE[lang], {
      style: "currency",
      currency: "CAD",
      currencyDisplay: "narrowSymbol",
    }).format(amount);
  } catch {
    return `$${amount.toFixed(2)}`;
  }
};

/** A date as a person writes it: `8 octobre 2026`, `October 8, 2026`. */
export const formatDate = (
  date: Date | string,
  lang: Language,
  timeZone = "America/Toronto"
): string => {
  const value = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(value.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(LOCALE[lang], {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone,
    }).format(value);
  } catch {
    return value.toISOString().slice(0, 10);
  }
};

/** A date with the time of day, for anything that happens at an hour rather than on a day. */
export const formatDateTime = (
  date: Date | string,
  lang: Language,
  timeZone = "America/Toronto"
): string => {
  const value = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(value.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(LOCALE[lang], {
      day: "numeric",
      month: "long",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone,
    }).format(value);
  } catch {
    return value.toISOString();
  }
};

/**
 * Which plural form a count takes.
 *
 * **French and English disagree about zero.** French writes "0 réservation" in the singular, which
 * is why the client's section 11 spells out `0 réservation / 1 réservation / 2 réservations`. Using
 * the English rule would produce "0 réservations" on every empty list.
 */
export const plural = (count: number, lang: Language): "one" | "other" => {
  if (lang === "fr") return Math.abs(count) < 2 ? "one" : "other";
  return Math.abs(count) === 1 ? "one" : "other";
};

/**
 * Fills `{placeholders}` in a template.
 *
 * An unknown or missing parameter is left exactly as written rather than replaced with `undefined`
 * or throwing. These strings are rendered inside notification sends, which are deliberately
 * fire-and-forget (`DO-NOT #8`): an exception here would be swallowed and the notification silently
 * lost, so a visible `{itemTitle}` in one message is the far better failure.
 */
export const interpolate = (template: string, params: Record<string, string | number> = {}): string =>
  template.replace(/\{(\w+)\}/g, (match, key: string) => {
    const value = params[key];
    return value === undefined || value === null ? match : String(value);
  });
