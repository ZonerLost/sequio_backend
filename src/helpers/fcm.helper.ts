import crypto from "crypto";
import { ENV } from "../config/env";
import { logger } from "../config/logger";

/**
 * Firebase Cloud Messaging, with **no npm dependency**.
 *
 * The obvious implementation is `firebase-admin`, and it is the one the old `// TODO` named. It
 * cannot be used: **a `package.json` change cannot ship through the crane-append deploy** (it needs
 * a real image build), and `firebase-admin` pulls in a large dependency tree for what is, underneath,
 * two HTTPS calls. So this does what `apple-auth.helper.ts`, `stripe.helper.ts` and
 * `geocoding.helper.ts` do and uses what Node already has.
 *
 * Two steps, both plain HTTP:
 *
 * 1. **Mint an access token.** Sign a JWT with the service account's private key and exchange it at
 *    Google's token endpoint for a one-hour OAuth token. That is the whole of the "authentication"
 *    `firebase-admin` performs.
 * 2. **Send.** POST the message to FCM's v1 endpoint for the project.
 *
 * ## The token is cached, because minting one costs a round trip
 *
 * A notification per booking event would otherwise make two HTTPS calls instead of one. The cache
 * expires a minute early, so a token is never used in the second it goes stale.
 *
 * ## A dead device token is cleared, not retried
 *
 * This is the part that matters operationally. An app that is uninstalled leaves a token that FCM
 * answers `UNREGISTERED` for — forever. Without clearing it, every notification to that member makes
 * a doomed HTTPS call for the life of the account, and the logs fill with failures that are not
 * failures. `sendPush` reports which tokens to forget, and the caller unsets them.
 */

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
/** Minted tokens last an hour; expire ours a minute early so one is never used as it lapses. */
const TOKEN_SAFETY_MARGIN_MS = 60 * 1000;

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

let cachedAccount: ServiceAccount | null | undefined;
let cachedToken: { token: string; expiresAt: number } | null = null;

/**
 * The credential, read once from the environment.
 *
 * **One variable holding the whole JSON**, rather than three separate fields. The private key is a
 * PEM block full of newlines, and an env var carrying it directly gets mangled by every shell,
 * dashboard and deploy tool in the chain — the classic symptom being
 * `error:0909006C:PEM routines:get_name:no start line`. Inside a JSON string those newlines are
 * already `\\n`-escaped, so the file's own format is the safe transport: paste it verbatim.
 *
 * `undefined` means "not looked at yet"; `null` means "looked, and there is none" — so a missing
 * credential is not re-parsed on every notification.
 */
const serviceAccount = (): ServiceAccount | null => {
  if (cachedAccount !== undefined) return cachedAccount;

  const raw = ENV.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) {
    cachedAccount = null;
    return null;
  }
  try {
    // Accept base64 too: some dashboards refuse a value containing braces and quotes.
    const text = raw.trim().startsWith("{")
      ? raw
      : Buffer.from(raw, "base64").toString("utf8");
    const parsed = JSON.parse(text) as ServiceAccount;
    if (!parsed.project_id || !parsed.client_email || !parsed.private_key) {
      throw new Error("missing project_id, client_email or private_key");
    }
    cachedAccount = parsed;
    logger.info("FCM credential loaded", { project: parsed.project_id });
    return parsed;
  } catch (err) {
    // Logged once, loudly, and never again — a broken credential is a deployment problem, and
    // repeating it per notification would bury everything else.
    logger.error("FIREBASE_SERVICE_ACCOUNT_JSON could not be parsed; push is disabled", {
      reason: String(err),
    });
    cachedAccount = null;
    return null;
  }
};

/** Whether push can work at all. Checked by callers so a missing credential is a quiet no-op. */
export const fcmConfigured = (): boolean => serviceAccount() !== null;

const b64url = (input: Buffer | string): string =>
  Buffer.from(input).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const accessToken = async (account: ServiceAccount): Promise<string> => {
  if (cachedToken && cachedToken.expiresAt > Date.now()) return cachedToken.token;

  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(
    JSON.stringify({
      iss: account.client_email,
      scope: FCM_SCOPE,
      aud: TOKEN_URL,
      iat: now,
      exp: now + 3600,
    })
  );
  const signature = b64url(
    crypto.sign("RSA-SHA256", Buffer.from(`${header}.${claims}`), account.private_key)
  );
  const assertion = `${header}.${claims}.${signature}`;

  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }).toString(),
  });
  const body = (await res.json()) as { access_token?: string; expires_in?: number; error?: string };
  if (!res.ok || !body.access_token) {
    throw new Error(`Google refused the service-account assertion: ${body.error ?? res.status}`);
  }

  cachedToken = {
    token: body.access_token,
    expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 - TOKEN_SAFETY_MARGIN_MS,
  };
  return cachedToken.token;
};

export interface PushResult {
  sent: boolean;
  /** True when the token is dead and the caller should stop storing it. */
  tokenIsDead: boolean;
  error?: string;
}

/**
 * Send one push.
 *
 * **Never throws.** Callers treat a notification as fire-and-forget (DO-NOT #8), and an unhandled
 * rejection is what `server.ts` turns into `process.exit(1)` — so a dead device token must not be
 * able to take the API down.
 *
 * `title` and `body` arrive **already rendered in the recipient's language**, because the operating
 * system draws the push itself: there is no client code between us and the lock screen to translate
 * anything.
 */
export const sendPush = async (
  token: string,
  title: string,
  body: string,
  data?: Record<string, string>
): Promise<PushResult> => {
  const account = serviceAccount();
  if (!account) return { sent: false, tokenIsDead: false, error: "fcm_not_configured" };

  try {
    const bearer = await accessToken(account);
    const res = await fetch(
      `https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearer}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message: {
            token,
            notification: { title, body },
            /**
             * FCM requires every `data` value to be a **string**. A number or a boolean is rejected
             * with a 400 that names neither the field nor the reason, so everything is coerced here
             * rather than trusted from the caller.
             */
            ...(data
              ? {
                  data: Object.fromEntries(
                    Object.entries(data)
                      .filter(([, v]) => v !== undefined && v !== null)
                      .map(([k, v]) => [k, String(v)])
                  ),
                }
              : {}),
            /** So a tapped notification opens the right screen rather than the launcher. */
            android: { priority: "high", notification: { click_action: "FLUTTER_NOTIFICATION_CLICK" } },
            apns: { payload: { aps: { sound: "default", badge: 1 } } },
          },
        }),
      }
    );

    if (res.ok) return { sent: true, tokenIsDead: false };

    const err = (await res.json().catch(() => ({}))) as {
      error?: { status?: string; message?: string; details?: { errorCode?: string }[] };
    };
    const status = err.error?.status ?? String(res.status);
    const code = err.error?.details?.find((d) => d.errorCode)?.errorCode;

    /**
     * **These two mean the token will never work again**, so the caller clears it. Everything else
     * — a 500 from Google, a quota, a network blip — is transient and the token is kept.
     *
     * `UNREGISTERED` is an uninstalled app or a reset device. `INVALID_ARGUMENT` on this endpoint is
     * almost always a malformed token rather than a malformed message, because the message is built
     * here and the token came from a client.
     */
    const dead = code === "UNREGISTERED" || status === "NOT_FOUND" || status === "INVALID_ARGUMENT";
    if (!dead) {
      logger.warn("FCM push failed", { status, message: err.error?.message });
    }
    return { sent: false, tokenIsDead: dead, error: code ?? status };
  } catch (err) {
    logger.error("FCM push threw", { reason: String(err) });
    return { sent: false, tokenIsDead: false, error: String(err) };
  }
};
