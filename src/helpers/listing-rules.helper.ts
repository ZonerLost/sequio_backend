/**
 * What an owner may and may not write in a listing — section 5.1 of the November 23–24 brief.
 *
 * > *"One item per listing. One category per listing. The owner can write how to use the item
 * > (example: 'indoor use only'). The owner **cannot** write his own rules about money, deposit,
 * > cancellation or damage."*
 *
 * The last line is the one with teeth. Atussa's cancellation tiers, deposit handling and damage
 * claims are platform policy with money attached; an owner writing *"$200 deposit, no refunds
 * within 7 days"* into a description is making a contract the platform will not honour, and the
 * renter who reads it and then gets Atussa's actual terms has been misled by the platform.
 *
 * ### Topic words are not the test
 *
 * "No damage, excellent condition" is a perfectly good description. "Please return it clean" is
 * usage guidance the client explicitly permits. What is refused is an owner **setting a term**:
 * an amount of money attached to a policy word, or an explicit rule phrase.
 *
 * So every pattern here needs two things in proximity — a policy topic *and* either a sum of
 * money or unmistakable rule-making language. That is narrower than it could be, deliberately,
 * for the same reason the text filter is: a listing refused for saying "no damage" teaches the
 * owner that the checker is stupid, and the next thing they write is a deposit demand in words.
 */

export type ListingRuleViolation = "own_money_terms" | "own_deposit_terms" | "own_cancellation_terms" | "own_damage_terms";

export interface ListingRuleHit {
  rule: ListingRuleViolation;
  match: string;
  message: string;
}

const MESSAGES: Record<ListingRuleViolation, string> = {
  own_money_terms:
    "Listings cannot set their own fees or charges. Atussa's pricing applies to every rental.",
  own_deposit_terms:
    "Listings cannot set their own security deposit. Atussa handles deposits for every rental.",
  own_cancellation_terms:
    "Listings cannot set their own cancellation or refund terms. Atussa's policy applies.",
  own_damage_terms:
    "Listings cannot set their own damage charges. Atussa's claims process applies.",
};

/** A sum of money, in the forms people actually write. `$50`, `50$`, `50 dollars`, `50€`. */
const MONEY = "(?:\\$\\s?\\d[\\d,.]*|\\d[\\d,.]*\\s?(?:\\$|dollars?|usd|cad|eur|euros?))";

/** Phrasing that is unmistakably the owner laying down a rule rather than describing an item. */
const RULE_VERB =
  "(?:require[sd]?|must\\s+pay|will\\s+be\\s+charged|i\\s+charge|you\\s+pay|charged\\s+an?|" +
  "my\\s+(?:policy|rule|terms)|non[-\\s]?refundable|no\\s+refunds?)";

const PATTERNS: { rule: ListingRuleViolation; pattern: RegExp }[] = [
  // "$200 deposit", "deposit of 200$", "security deposit required"
  {
    rule: "own_deposit_terms",
    pattern: new RegExp(
      `(?:${MONEY}[^.]{0,30}\\bdeposits?\\b|\\bdeposits?\\b[^.]{0,30}${MONEY}|` +
        `\\b(?:security|damage)\\s+deposit\\b[^.]{0,40}\\b(?:required|needed|mandatory)\\b)`,
      "i"
    ),
  },
  // "no refunds", "non-refundable", "cancellation fee of $50", "48 hour cancellation policy"
  {
    rule: "own_cancellation_terms",
    pattern: new RegExp(
      `(?:\\bno\\s+refunds?\\b|\\bnon[-\\s]?refundable\\b|` +
        `\\bcancellation\\b[^.]{0,30}(?:${MONEY}|\\bfee\\b|\\bpolicy\\b|\\bcharge\\b))`,
      "i"
    ),
  },
  // "you pay for any damage", "$300 if damaged", "you will be charged for scratches"
  {
    rule: "own_damage_terms",
    pattern: new RegExp(
      `(?:${MONEY}[^.]{0,40}\\b(?:damage[sd]?|broken|scratch(?:es|ed)?|lost)\\b|` +
        `\\b(?:damage[sd]?|broken|scratch(?:es|ed)?|lost)\\b[^.]{0,40}${MONEY}|` +
        `${RULE_VERB}[^.]{0,40}\\b(?:damage[sd]?|broken|scratch(?:es|ed)?|lost)\\b)`,
      "i"
    ),
  },
  // Any other owner-set charge: "late fee of $20", "cleaning fee 30$", "I require a $100 bond"
  {
    rule: "own_money_terms",
    pattern: new RegExp(
      `(?:\\b(?:late|cleaning|service|delivery|admin(?:istration)?)\\s+fees?\\b[^.]{0,30}${MONEY}|` +
        `${MONEY}[^.]{0,30}\\b(?:late|cleaning|service|admin(?:istration)?)\\s+fees?\\b|` +
        `${RULE_VERB}[^.]{0,30}${MONEY})`,
      "i"
    ),
  },
];

/**
 * Finds owner-written policy in a listing's own words.
 *
 * Returns every rule that fired, like the text filter, so an owner fixing one is not then refused
 * for another they could have fixed at the same time.
 */
export const findOwnPolicyTerms = (text: string | null | undefined): ListingRuleHit[] => {
  if (!text || typeof text !== "string") return [];

  const hits: ListingRuleHit[] = [];
  for (const { rule, pattern } of PATTERNS) {
    const m = text.match(pattern);
    if (m && !hits.some((h) => h.rule === rule)) {
      hits.push({ rule, match: m[0].slice(0, 80), message: MESSAGES[rule] });
    }
  }
  return hits;
};

export const describeListingRuleHits = (hits: ListingRuleHit[]): string =>
  hits.map((h) => h.message).join(" ");
