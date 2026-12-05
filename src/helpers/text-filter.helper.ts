/**
 * Keeping the deal inside the app — section 5.2 of the client's November 23–24 brief.
 *
 * Their stated goal for the whole of section 5 is that *"members must not be able to make the deal
 * outside the app"*. Contact details in a listing or an early message are how that happens: the two
 * parties move to text message, agree a cash price, and Atussa carries the liability for a rental
 * it never saw and earns nothing from.
 *
 * **The hard part is not detection, it is not being wrong.** Their own brief gives both sides of
 * it: `"514 555-1234"` must be blocked and `"2024 model, 1800 W"` must pass. A filter that refuses
 * a legitimate listing teaches an owner to fight it, and the next thing they write is a phone
 * number with words for digits. Every rule here is therefore narrower than it could be, and the
 * cases that nearly matched are listed in the tests rather than guessed at.
 *
 * ### What is deliberately *not* blocked
 *
 * - **Numbers that are obviously not phone numbers**: model years, wattages, dimensions, prices,
 *   serial-looking strings with letters in them. The digit rule needs seven digits in a plausible
 *   phone *shape*, not seven digits anywhere in the text.
 * - **The word "point" or "dot" in ordinary use.** "Point and shoot camera" is a real listing.
 *   Those words only count inside something already shaped like a domain.
 * - **A street name on its own.** "Collected from the Plateau" is fine; a civic number followed by
 *   a street type is not.
 * - **Anything at all once the two parties have a confirmed booking.** They have to meet. See
 *   `shouldFilterConversation`.
 *
 * ### Why the rules return a reason
 *
 * Their brief: *"Block the text and tell the user why"*. A bare rejection reads as a bug. Each hit
 * carries a machine-readable `rule` so the app can show its own translated sentence, and an English
 * `message` for clients that have none.
 */

/** The rules, in the order the client lists them. */
export type TextFilterRule =
  | "link"
  | "email"
  | "street_address"
  | "phone_number"
  | "emoji_wall";

export interface TextFilterHit {
  rule: TextFilterRule;
  /** The offending fragment, for the log and for an administrator — never echoed to the sender. */
  match: string;
  /** English fallback. The app should render its own copy keyed on `rule`. */
  message: string;
}

const MESSAGES: Record<TextFilterRule, string> = {
  link: "Links are not allowed. Keep the conversation in Atussa.",
  email: "Email addresses are not allowed. Keep the conversation in Atussa.",
  street_address: "Street addresses are not allowed before a booking is confirmed.",
  phone_number: "Phone numbers are not allowed. Keep the conversation in Atussa.",
  emoji_wall: "Too many emojis in a row.",
};

/**
 * Folds the tricks people use to write a domain past a naive filter.
 *
 * `"www . site . com"`, `"site point com"`, `"site dot ca"` and `"site(dot)ca"` all become
 * `"site.com"` / `"site.ca"` before the link rule runs. The client names the first three
 * explicitly.
 *
 * Done on a **copy** used only for matching: the stored text is never rewritten, because a filter
 * that edits somebody's listing is a different and much worse feature.
 */
const TLD =
  "(?:com|ca|net|org|io|co|info|biz|app|dev|me|shop|store|site|online|fr|us|uk|gg|xyz|link|page)";

const normaliseForLinks = (text: string): string =>
  text
    .toLowerCase()
    // "www . site . com" -> "www.site.com". Safe on prose because every rule below still needs a
    // known top-level domain to fire.
    .replace(/\s*\.\s*/g, ".")
    // "h t t p s"
    .replace(/\bh\s*t\s*t\s*p\s*s?\b/g, "http");

/**
 * Separators written as words — the client names "site point com" and "site dot ca".
 *
 * These are **not** done by folding `dot`/`point`/`at` into punctuation everywhere, which is what
 * the first version did. That turned *"Meet at the point near the park"* into something shaped
 * like an email address and refused it. The words only count when what follows them is a top-level
 * domain we recognise, so the whole fragment has to look like a domain before any of it matters.
 */
const SEP = "\\s*[([{]?\\s*";
const SEP_END = "\\s*[)\\]}]?\\s*";
const WORDED_DOMAIN = new RegExp(
  `\\b[a-z0-9-]{2,}${SEP}(?:dot|point)${SEP_END}${TLD}\\b`,
  "i"
);
const WORDED_EMAIL = new RegExp(
  `\\b[a-z0-9._+-]{2,}${SEP}(?:at|arobase)${SEP_END}[a-z0-9-]{2,}` +
    `(?:${SEP}(?:dot|point)${SEP_END}|\\s*\\.\\s*)${TLD}\\b`,
  "i"
);

/**
 * A domain we would recognise. Deliberately a **known** top-level list rather than `\.[a-z]{2,}`,
 * which matches "Ex. : chaussures" and every sentence that ends a word with a full stop followed by
 * two letters.
 */

const LINK_PATTERNS: RegExp[] = [
  // An explicit scheme is always a link, whatever follows.
  /\bhttps?:\/\/\S+/,
  // www.anything
  /\bwww\.[a-z0-9-]+/,
  // bare domain: two or more labels ending in a TLD we know
  new RegExp(`\\b[a-z0-9][a-z0-9-]{1,}\\.(?:[a-z0-9-]+\\.)*${TLD}\\b`),
];

const EMAIL = /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/i;

/**
 * A civic number followed by a street type, in English or French.
 *
 * Requiring the **number** is what keeps "meet me in Rosemont" and "near Sherbrooke station" out of
 * it. Requiring the **street type** is what keeps "1800 W" and "2024 model" out of it.
 */
const STREET_ADDRESS =
  /\b\d{1,5}\s+(?:[a-zà-ÿ0-9'.-]+\s+){0,3}(?:st|street|rue|ave|avenue|av|blvd|boulevard|boul|rd|road|chemin|ch|dr|drive|way|lane|ln|court|crt|place|pl|terrace|terr|croissant|cres|crescent|montée|montee|rang|route|rte)\b\.?/i;

/**
 * Seven or more digits in a **phone shape**.
 *
 * The client's rule is "7 numbers or more in a row, even with spaces, dashes or dots between them".
 * Taken literally that blocks `"Serial 12345678"` and a date range written `2024.01.01`, so this
 * narrows it in one way only: the digits must not be glued to letters (`1800W`, `A1234567`), which
 * is what every false positive in their own example looks like. A bare `12345678` still blocks —
 * it is a plausible number and there is no honest reading of it in a rental listing.
 *
 * `(?<![\d\w])` and the trailing guard do the work. Separators may be spaces, dashes, dots,
 * brackets or the unicode dashes a phone keyboard produces.
 */
const PHONE = /(?<![\w])(?:\+?\d[\s().‐-―-]{0,2}){7,}\d(?![\w])/;

/** More than three emoji in a row, per the client. Pictographs, not every symbol. */
const EMOJI_WALL = /(?:\p{Extended_Pictographic}️?[‍\p{Extended_Pictographic}️]*){4,}/u;

/**
 * Digits that are plainly *not* a phone number, checked before the phone rule bites.
 *
 * Only two exemptions, both narrow, because every one of these is a hole somebody can write a
 * phone number through:
 *
 * 1. **Fewer than seven digits.** The client's own threshold.
 * 2. **A date.** `2024.01.01` and `01-01-2024` are three groups where one is four digits long and
 *    the others are one or two. A listing that says "available 2024.01.01 to 2024.12.31" is not
 *    passing anyone a number.
 *
 * An earlier version exempted *any* run of four or more short groups, meaning to catch dimensions.
 * It caught `5 1 4 5 5 5 1 2 3 4` instead — a phone number typed with spaces between every digit,
 * which is precisely the evasion the client's "even with spaces" clause is about. Dimensions are
 * safe without it: `10 x 20 x 30` never matches in the first place, because `x` is not one of the
 * separators the phone pattern allows between digits.
 */
const isNotAPhoneNumber = (fragment: string): boolean => {
  const digits = fragment.replace(/\D/g, "");
  if (digits.length < 7) return true;

  const groups = fragment.split(/[^\d]+/).filter(Boolean);
  const isDate =
    groups.length === 3 &&
    groups.some((g) => g.length === 4) &&
    groups.filter((g) => g.length <= 2).length === 2;
  return isDate;
};

export interface TextFilterOptions {
  /**
   * Skips the street-address rule. Used for a listing's own location fields, where an address is
   * the point, and after a booking is confirmed.
   */
  allowAddress?: boolean;
}

/**
 * Runs every rule over one piece of text and returns what it found.
 *
 * Returns **all** hits rather than the first, because telling someone their message has a link and
 * then, on their second attempt, that it also has a phone number, is how a person comes to believe
 * the filter is broken.
 */
export const findProhibitedContent = (
  text: string | null | undefined,
  options: TextFilterOptions = {}
): TextFilterHit[] => {
  if (!text || typeof text !== "string") return [];

  const hits: TextFilterHit[] = [];
  const add = (rule: TextFilterRule, match: string) => {
    if (!hits.some((h) => h.rule === rule)) {
      hits.push({ rule, match: match.slice(0, 80), message: MESSAGES[rule] });
    }
  };

  const folded = normaliseForLinks(text);

  const emailMatch = folded.match(EMAIL) ?? text.match(EMAIL) ?? text.match(WORDED_EMAIL);
  if (emailMatch) add("email", emailMatch[0]);

  if (!emailMatch) {
    // An email contains a domain, so a message that is only an address says "email" once rather
    // than reporting the same fragment twice.
    for (const pattern of [...LINK_PATTERNS, WORDED_DOMAIN]) {
      const m = folded.match(pattern) ?? text.match(pattern);
      if (m) {
        add("link", m[0]);
        break;
      }
    }
  }

  if (!options.allowAddress) {
    const street = text.match(STREET_ADDRESS);
    if (street) add("street_address", street[0]);
  }

  const phone = text.match(PHONE);
  if (phone && !isNotAPhoneNumber(phone[0])) add("phone_number", phone[0].trim());

  const emoji = text.match(EMOJI_WALL);
  if (emoji) add("emoji_wall", emoji[0]);

  return hits;
};

/** True when any rule fires. */
export const containsProhibitedContent = (
  text: string | null | undefined,
  options?: TextFilterOptions
): boolean => findProhibitedContent(text, options).length > 0;

/**
 * One sentence for the error body, naming every rule that fired.
 *
 * The fragment that matched is **not** included. Echoing "we blocked 514 555-1234" back to the
 * person who typed it adds nothing they do not know and puts the contact detail into logs, error
 * trackers and support tickets, which is the opposite of the point.
 */
export const describeHits = (hits: TextFilterHit[]): string =>
  hits.map((h) => h.message).join(" ");
