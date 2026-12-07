/**
 * Quebec-only — section 6.1 of the client's November 23–24 brief.
 *
 * > *"Only people who live in Quebec can use the app (renters and owners)."*
 *
 * ### One probe decided the whole design, again
 *
 * `scripts/probe-residency.cjs` against the live database, 2026-12-07:
 *
 * ```
 * users: 39 total, 14 with any province at all
 *   null: 25        "Canada": 12       "United States of America": 1      "Quebec": 1
 * a strict "province is Quebec" check would admit 1 of 39 accounts and refuse 38
 * ```
 *
 * **Eleven of the twelve owners would be refused.** So "only Quebec residents may use the app" is
 * not a strict policy today, it is a platform-wide outage over a field nobody was ever properly
 * asked for — exactly the shape of the 18+ finding, and it gets the same answer: a switch that
 * defaults to `off`, a prompt, and enforcement only once the client has decided about the
 * accounts that predate the requirement.
 *
 * ### The field is also full of countries
 *
 * Twelve accounts have `province: "Canada"`, which is a country. `location.province` has always
 * been free text with nothing checking it, which is the same reason the geocoder had to learn to
 * ignore it. So this normalises rather than trusts: `"Québec"`, `"quebec"`, `"QC"` and `"qc"` all
 * become `QC`, and a country name becomes `null` rather than being mistaken for a province.
 */
import { ENV } from "../config/env";

export type ResidencyMode = "off" | "new_accounts" | "all";

export const residencyMode = (): ResidencyMode =>
  (ENV.RESIDENCY_ENFORCEMENT as ResidencyMode) ?? "off";

/** The province Atussa operates in. One place, so opening a second one is one edit. */
export const ALLOWED_PROVINCES = ["QC"] as const;

/** Canadian provinces and territories, with the spellings people actually type. */
const PROVINCE_ALIASES: Record<string, string> = {
  qc: "QC", quebec: "QC", québec: "QC", pq: "QC",
  on: "ON", ontario: "ON",
  bc: "BC", "british columbia": "BC", "colombie-britannique": "BC",
  ab: "AB", alberta: "AB",
  mb: "MB", manitoba: "MB",
  sk: "SK", saskatchewan: "SK",
  ns: "NS", "nova scotia": "NS", "nouvelle-écosse": "NS",
  nb: "NB", "new brunswick": "NB", "nouveau-brunswick": "NB",
  nl: "NL", newfoundland: "NL", "newfoundland and labrador": "NL",
  pe: "PE", "prince edward island": "PE", pei: "PE",
  yt: "YT", yukon: "YT",
  nt: "NT", "northwest territories": "NT",
  nu: "NU", nunavut: "NU",
};

/**
 * Words that are not provinces, however often they appear in the province field.
 *
 * Without this, `"Canada"` reads as an unrecognised province and an account is told to correct
 * something it cannot tell is wrong. Treated as absent instead: they were never really asked.
 */
const NOT_A_PROVINCE = /^(canada|usa|united states(\s+of\s+america)?|us|ca)$/i;

/**
 * Turns whatever is in the province field into a province code, or null.
 *
 * Null means **unknown**, never "somewhere else" — the distinction DO-NOT #13 is about. An
 * account with `"Canada"` has not told us it is outside Quebec; it has told us nothing.
 */
export const normaliseProvince = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || NOT_A_PROVINCE.test(trimmed)) return null;
  return PROVINCE_ALIASES[trimmed.toLowerCase()] ?? null;
};

export interface ResidencyStatus {
  /** The normalised code, or null when nothing usable is on record. */
  province: string | null;
  /** True when the province is one Atussa serves. */
  allowed: boolean;
  /** Ask for it: nothing usable is stored. True for 38 of 39 accounts today. */
  needsProvince: boolean;
  /** Refuse renting and listing. Only ever true when the switch says so. */
  blocked: boolean;
}

export const residencyStatusOf = (
  user: { location?: { province?: unknown } | null; createdAt?: Date } | null | undefined
): ResidencyStatus => {
  const province = normaliseProvince(user?.location?.province);
  const allowed = province !== null && (ALLOWED_PROVINCES as readonly string[]).includes(province);
  const needsProvince = province === null;
  const mode = residencyMode();

  /**
   * Blocking is decided by the switch, and the two cases are different.
   *
   * Somebody who has **said** they are in Ontario is outside the service area at any setting
   * above `off` — that is a fact they gave us. Somebody who has said **nothing** is only refused
   * at `all`, because 25 of 39 accounts have no province at all and they were never asked.
   */
  let blocked = false;
  if (mode !== "off") {
    if (!needsProvince && !allowed) blocked = true;
    if (needsProvince && mode === "all") blocked = true;
  }

  return { province, allowed, needsProvince, blocked };
};

export const RESIDENCY_REFUSAL_MESSAGE =
  "Atussa is available in Quebec only. Add your province to your profile to continue.";

export const OUTSIDE_QUEBEC_MESSAGE =
  "Atussa is available in Quebec only, and your profile is set to another province.";
