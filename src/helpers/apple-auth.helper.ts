import crypto from "crypto";
import { ENV } from "../config/env";
import { logger } from "../config/logger";

/**
 * Verifies an **Sign in with Apple** identity token, with no npm dependency.
 *
 * Google's path uses `google-auth-library`, which is already installed. Apple's equivalent is not,
 * and **a `package.json` change cannot ship through the crane-append deploy** — it needs a real image
 * build. So this does what `stripe.helper.ts` and `geocoding.helper.ts` do and uses what Node already
 * has: `crypto.createPublicKey` accepts a JWK directly (Node 15+), which is the whole of the hard
 * part. Everything else is three base64url decodes and a signature check.
 *
 * ## Why Apple needs this at all
 *
 * The App Store requires Sign in with Apple once an app offers any other third-party sign-in, and
 * this one offers Google. So the button is not a nice-to-have: without it the app can be rejected.
 * The app team shipped it hidden on Android and saying "not available" on iOS, which is the right
 * stop-gap and not a solution.
 *
 * ## What is actually checked
 *
 * An identity token is a JWT signed by Apple with RS256. Verifying it means all of:
 *
 * - the **signature**, against the Apple public key whose `kid` the header names;
 * - **`iss`** is `https://appleid.apple.com` — not any issuer that happens to sign an RS256 token;
 * - **`aud`** is our own bundle id, or the token belongs to a different app entirely;
 * - **`exp`** has not passed, with a small clock skew allowance.
 *
 * Skipping any one of them makes the rest decorative: a token that is correctly signed by Apple for
 * *somebody else's* app is still a valid Apple token, and accepting it would let that app's users
 * sign in here as whoever they like.
 */

/** Apple's published signing keys. Rotated, so they are fetched and cached rather than pinned. */
const APPLE_KEYS_URL = "https://appleid.apple.com/auth/keys";
const APPLE_ISSUER = "https://appleid.apple.com";

/**
 * How long a fetched key set is trusted. Apple rotates keys without notice and a token signed by a
 * brand-new key must not be refused for an hour, so the cache is short and a **miss on `kid`
 * refetches immediately** rather than waiting for the TTL.
 */
const KEY_CACHE_MS = 60 * 60 * 1000;

/** Tolerance for a phone whose clock is a little out. Apple tokens are short-lived anyway. */
const CLOCK_SKEW_SECONDS = 60;

interface AppleJwk {
  kty: string;
  kid: string;
  use?: string;
  alg?: string;
  n: string;
  e: string;
}

let keyCache: { at: number; keys: AppleJwk[] } | null = null;

const fetchAppleKeys = async (force = false): Promise<AppleJwk[]> => {
  if (!force && keyCache && Date.now() - keyCache.at < KEY_CACHE_MS) return keyCache.keys;

  const res = await fetch(APPLE_KEYS_URL);
  if (!res.ok) {
    // A stale key set beats no key set: Apple being briefly unreachable should not lock everyone out.
    if (keyCache) {
      logger.warn("Apple key fetch failed; serving the cached set", { status: res.status });
      return keyCache.keys;
    }
    throw new Error(`Apple returned ${res.status} for its signing keys`);
  }
  const body = (await res.json()) as { keys?: AppleJwk[] };
  const keys = body.keys ?? [];
  if (keys.length === 0) throw new Error("Apple returned no signing keys");
  keyCache = { at: Date.now(), keys };
  return keys;
};

const b64urlToBuffer = (value: string): Buffer =>
  Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64");

const decodeSegment = <T>(segment: string): T =>
  JSON.parse(b64urlToBuffer(segment).toString("utf8")) as T;

export interface AppleIdentity {
  /** Apple's stable per-user identifier. **This is the only durable key** — see below. */
  appleId: string;
  email?: string;
  /**
   * Apple lets a user hide their real address behind `@privaterelay.appleid.com`. It is a real,
   * deliverable address that forwards, so it is stored and used like any other — but it means an
   * email match is **not** a reliable way to recognise a returning user. `appleId` is.
   */
  isPrivateRelay: boolean;
  emailVerified: boolean;
}

/**
 * Verify the token and return who it is about.
 *
 * Throws on anything that does not check out. The caller turns that into a 401 — it never
 * distinguishes *why* for the client, because "wrong audience" and "bad signature" are both just
 * "this token is not usable" to an app, and the detail belongs in the log rather than in a response
 * that an attacker can read.
 */
export const verifyAppleIdentityToken = async (
  identityToken: string
): Promise<AppleIdentity> => {
  const parts = identityToken.split(".");
  if (parts.length !== 3) throw new Error("not a JWT");

  const [headerB64, payloadB64, signatureB64] = parts;
  const header = decodeSegment<{ kid?: string; alg?: string }>(headerB64);

  if (header.alg !== "RS256") {
    /**
     * **`alg` is checked before anything else, and `none` is the reason.** A JWT library that trusts
     * the header's algorithm can be handed `alg: "none"` with an empty signature and will happily
     * call it valid. Apple signs with RS256; anything else is not an Apple token.
     */
    throw new Error(`unexpected alg "${String(header.alg)}"`);
  }
  if (!header.kid) throw new Error("no kid in the header");

  let keys = await fetchAppleKeys();
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    // Apple rotated. Refetch once rather than refusing a legitimate new key for the cache's TTL.
    keys = await fetchAppleKeys(true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) throw new Error(`no Apple key matches kid ${header.kid}`);

  // `crypto.JsonWebKey` is not exported by this @types/node, but the runtime accepts a plain JWK
  // object with `format: "jwk"` (Node 15+), which is what makes this dependency-free at all.
  const publicKey = crypto.createPublicKey({
    key: jwk as unknown as crypto.KeyObject,
    format: "jwk",
  } as unknown as crypto.PublicKeyInput);
  const verified = crypto.verify(
    "RSA-SHA256",
    Buffer.from(`${headerB64}.${payloadB64}`),
    publicKey,
    b64urlToBuffer(signatureB64)
  );
  if (!verified) throw new Error("signature does not verify");

  const payload = decodeSegment<{
    iss?: string;
    aud?: string | string[];
    sub?: string;
    exp?: number;
    email?: string;
    email_verified?: boolean | string;
    is_private_email?: boolean | string;
  }>(payloadB64);

  if (payload.iss !== APPLE_ISSUER) throw new Error(`issuer is "${String(payload.iss)}"`);

  /**
   * **The audience check is the one that matters most.** A token Apple signed for another app is
   * cryptographically perfect and belongs to somebody else's users; without this, anyone who can get
   * a token from any Apple app could present it here.
   */
  const audience = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  const expected = ENV.APPLE_BUNDLE_ID;
  if (!expected) {
    throw new Error("APPLE_BUNDLE_ID is not configured, so no token can be trusted");
  }
  if (!audience.includes(expected)) {
    throw new Error(`audience ${JSON.stringify(audience)} is not ${expected}`);
  }

  const now = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp + CLOCK_SKEW_SECONDS < now) throw new Error("token has expired");
  if (!payload.sub) throw new Error("no sub");

  // Apple sends these as the strings "true"/"false" on some paths and booleans on others.
  const asBool = (v: unknown) => v === true || v === "true";

  return {
    appleId: payload.sub,
    email: payload.email,
    isPrivateRelay: asBool(payload.is_private_email),
    emailVerified: asBool(payload.email_verified),
  };
};
