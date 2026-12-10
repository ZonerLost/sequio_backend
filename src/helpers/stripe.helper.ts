import crypto from "crypto";
import { ENV } from "../config/env";
import { AppError } from "../middleware/error.middleware";
import { HTTP_STATUS } from "../config/constants";
import { logger } from "../config/logger";

/**
 * Stripe over plain HTTPS, deliberately without the `stripe` SDK.
 *
 * Adding a dependency would force a full Docker image rebuild, and this deploy path ships by appending
 * the compiled `dist/` onto the live image (see CLAUDE.md → Deploying). The runtime is Node 24, so
 * `fetch` and `crypto` cover everything Connect onboarding needs.
 */

const API = "https://api.stripe.com/v1";
const API_V2 = "https://api.stripe.com/v2";
// Pinned: an account's default API version can change under us, which would silently alter payloads.
const STRIPE_VERSION = "2024-06-20";
/**
 * Accounts v2 lives behind a dated release, and which one depends on the liability model:
 *
 * - Stripe-carried losses with an Express dashboard is in public preview, so it needs ".preview".
 *   ".endive" rejects that combination with "This account configuration is not supported".
 * - Platform-carried losses works on the stable ".endive", but only once the Connect platform
 *   profile declares that liability.
 *
 * Both verified against the live account on 2026-10-07.
 */
const STRIPE_VERSION_V2 =
  ENV.STRIPE_CONNECT_LOSSES_COLLECTOR === "stripe" ? "2026-09-30.preview" : "2026-09-30.endive";
const TIMEOUT_MS = 20_000;
/** Stripe's own recommendation: reject signatures older than five minutes (replay protection). */
const SIGNATURE_TOLERANCE_SECONDS = 300;

export const stripeConfigured = (): boolean => Boolean(ENV.STRIPE_SECRET_KEY);

/**
 * Stripe errors that describe this platform's own configuration rather than the current request.
 * They are written for developers — the Connect one tells the reader to run the Stripe CLI — so they
 * must never reach an app user. Narrow on purpose: a declined card or a bad id still passes through
 * with Stripe's own wording, which is genuinely useful to a client.
 */
const PLATFORM_CONFIG_ERRORS = [
  /signed up for Connect/i, // Connect was never enabled on the account
  /responsibilities of managing losses/i, // Connect platform profile not completed
  /This account configuration is not supported/i,
  /no longer recommends Accounts v1/i, // we are calling the wrong API version
  /Invalid API Key/i,
  /(test|live)mode key.*(live|test)mode/i, // keys crossed between modes
  /You did not provide an API key/i,
];

/** Stripe takes form-encoded bodies with bracketed paths: metadata[userId], capabilities[transfers][requested]. */
const encode = (params: Record<string, unknown>, prefix = ""): string[] => {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    const path = prefix ? `${prefix}[${key}]` : key;
    if (Array.isArray(value)) {
      value.forEach((entry, i) => {
        if (entry !== null && typeof entry === "object") {
          parts.push(...encode(entry as Record<string, unknown>, `${path}[${i}]`));
        } else {
          parts.push(`${encodeURIComponent(`${path}[${i}]`)}=${encodeURIComponent(String(entry))}`);
        }
      });
    } else if (typeof value === "object") {
      parts.push(...encode(value as Record<string, unknown>, path));
    } else {
      parts.push(`${encodeURIComponent(path)}=${encodeURIComponent(String(value))}`);
    }
  }
  return parts;
};

interface StripeErrorBody {
  error?: { message?: string; type?: string; code?: string };
}

/**
 * One Stripe call. Throws AppError so a Stripe failure surfaces as a real status code and the actual
 * Stripe message, instead of a generic 500 nobody can act on.
 *
 * `idempotencyKey` matters on every POST that creates something: without it a retried request (or an
 * impatient double tap) creates a second Connect account for the same owner.
 */
export const stripeRequest = async <T>(
  method: "GET" | "POST",
  path: string,
  params?: Record<string, unknown>,
  idempotencyKey?: string
): Promise<T> => {
  if (!stripeConfigured()) {
    throw new AppError(
      "Payouts are not configured on this server yet",
      HTTP_STATUS.SERVICE_UNAVAILABLE
    );
  }

  const body = params ? encode(params).join("&") : undefined;
  const url = method === "GET" && body ? `${API}${path}?${body}` : `${API}${path}`;

  const headers: Record<string, string> = {
    Authorization: `Bearer ${ENV.STRIPE_SECRET_KEY}`,
    "Stripe-Version": STRIPE_VERSION,
  };
  if (method === "POST") headers["Content-Type"] = "application/x-www-form-urlencoded";
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: method === "POST" ? (body ?? "") : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new AppError(
      `Could not reach Stripe (${(err as Error).name})`,
      HTTP_STATUS.SERVICE_UNAVAILABLE
    );
  }

  const text = await response.text();
  const json = text ? (JSON.parse(text) as T & StripeErrorBody) : ({} as T & StripeErrorBody);

  if (!response.ok) {
    const message = json.error?.message ?? `Stripe returned ${response.status}`;

    // Some Stripe 4xx messages describe *our* setup, not anything the user did, and they are written
    // for developers: the Connect one literally tells the reader to run the Stripe CLI. Passing that
    // through meant an owner tapping "Set up payouts" saw internal tooling instructions. These become
    // a plain 503, with the real message kept in the logs where it is useful.
    if (PLATFORM_CONFIG_ERRORS.some((pattern) => pattern.test(message))) {
      logger.error("Stripe platform configuration error", { path, status: response.status, message });
      throw new AppError(
        "Payments are not fully set up on this server yet. Please try again later.",
        HTTP_STATUS.SERVICE_UNAVAILABLE
      );
    }

    // Anything else is about this request — a declined card, a bad id — so Stripe's wording helps.
    // 4xx from Stripe is our request's fault, so keep it a 4xx rather than reporting a server error.
    const status = response.status >= 400 && response.status < 500 ? HTTP_STATUS.BAD_REQUEST : HTTP_STATUS.BAD_GATEWAY;
    throw new AppError(`Stripe: ${message}`, status);
  }

  return json as T;
};

/**
 * Verifies a `Stripe-Signature` header against the exact bytes Stripe signed.
 *
 * Returns the parsed event, or throws. Never parse the body before this passes: a forged event could
 * otherwise flip an account to "payouts enabled".
 */
export const verifyStripeWebhook = <T>(rawBody: Buffer | string, signatureHeader?: string): T => {
  const secret = ENV.STRIPE_WEBHOOK_SECRET;
  if (!secret) {
    // Fail closed. The RevenueCat webhook skips its check when unset; that mistake is not repeated here.
    throw new AppError("Stripe webhook secret is not configured", HTTP_STATUS.SERVICE_UNAVAILABLE);
  }
  if (!signatureHeader) {
    throw new AppError("Missing Stripe-Signature header", HTTP_STATUS.BAD_REQUEST);
  }

  const parts = signatureHeader.split(",").reduce<Record<string, string[]>>((acc, pair) => {
    const [k, v] = pair.split("=");
    if (k && v) (acc[k.trim()] ??= []).push(v.trim());
    return acc;
  }, {});

  const timestamp = parts.t?.[0];
  const signatures = parts.v1 ?? [];
  if (!timestamp || signatures.length === 0) {
    throw new AppError("Malformed Stripe-Signature header", HTTP_STATUS.BAD_REQUEST);
  }

  const age = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp));
  if (!Number.isFinite(age) || age > SIGNATURE_TOLERANCE_SECONDS) {
    throw new AppError("Stripe signature timestamp is outside the tolerance", HTTP_STATUS.BAD_REQUEST);
  }

  const payload = typeof rawBody === "string" ? rawBody : rawBody.toString("utf8");
  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${payload}`)
    .digest("hex");

  const matches = signatures.some((candidate) => {
    const a = Buffer.from(expected, "utf8");
    const b = Buffer.from(candidate, "utf8");
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  });
  if (!matches) throw new AppError("Stripe signature does not match", HTTP_STATUS.UNAUTHORIZED);

  return JSON.parse(payload) as T;
};

/**
 * One Accounts v2 call. Separate from stripeRequest because v2 differs in three ways that matter:
 * a /v2 base path, a JSON body rather than form encoding, and its own dated API version.
 *
 * Only account *creation* needs this. Stripe documents that a v2 account id can be passed to v1
 * endpoints, so account links, status reads and PaymentIntents all stay on v1 and keep working.
 */
export const stripeRequestV2 = async <T>(
  method: "GET" | "POST",
  path: string,
  body?: Record<string, unknown>,
  idempotencyKey?: string
): Promise<T> => {
  if (!stripeConfigured()) {
    throw new AppError(
      "Payments are not configured on this server yet",
      HTTP_STATUS.SERVICE_UNAVAILABLE
    );
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${ENV.STRIPE_SECRET_KEY}`,
    "Stripe-Version": STRIPE_VERSION_V2,
    "Content-Type": "application/json",
  };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

  let response: Response;
  try {
    response = await fetch(`${API_V2}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new AppError(
      `Could not reach Stripe (${(err as Error).name})`,
      HTTP_STATUS.SERVICE_UNAVAILABLE
    );
  }

  const text = await response.text();
  const json = text ? (JSON.parse(text) as T & StripeErrorBody) : ({} as T & StripeErrorBody);

  if (!response.ok) {
    const message = json.error?.message ?? `Stripe returned ${response.status}`;
    // Same rule as v1: a message about our own setup is for the logs, not for an app user. The
    // platform-profile one lands here until the loss responsibilities are declared in the dashboard.
    if (PLATFORM_CONFIG_ERRORS.some((pattern) => pattern.test(message))) {
      logger.error("Stripe platform configuration error", { path, status: response.status, message });
      throw new AppError(
        "Payments are not fully set up on this server yet. Please try again later.",
        HTTP_STATUS.SERVICE_UNAVAILABLE
      );
    }
    const status = response.status >= 400 && response.status < 500 ? HTTP_STATUS.BAD_REQUEST : HTTP_STATUS.BAD_GATEWAY;
    throw new AppError(`Stripe: ${message}`, status);
  }

  return json as T;
};

/** The subset of a Connect account this app reads. Bank details deliberately never leave Stripe. */
export interface StripeConnectAccount {
  id: string;
  charges_enabled?: boolean;
  payouts_enabled?: boolean;
  details_submitted?: boolean;
  country?: string;
  default_currency?: string;
  requirements?: { currently_due?: string[]; disabled_reason?: string | null };
  external_accounts?: { data?: Array<{ last4?: string; bank_name?: string }> };
  metadata?: Record<string, string>;
}

export interface StripePaymentIntent {
  id: string;
  object: "payment_intent";
  amount: number;
  currency: string;
  status: string;
  client_secret: string;
  latest_charge?: string;
  transfer_data?: { destination?: string };
  application_fee_amount?: number;
  metadata?: Record<string, string>;
}

export interface StripeRefund {
  id: string;
  object: "refund";
  amount: number;
  currency: string;
  status: string;
  payment_intent?: string;
  charge?: string;
}

export interface StripeTransfer {
  id: string;
  object: "transfer";
  amount: number;
  currency: string;
  destination: string;
  /** Null when the transfer was funded from the available balance rather than a named charge. */
  balance_transaction?: string | null;
  source_transaction?: string | null;
  transfer_group?: string | null;
  reversed?: boolean;
  amount_reversed?: number;
  metadata?: Record<string, string>;
}

export interface StripeTransferReversal {
  id: string;
  object: "transfer_reversal";
  amount: number;
  currency: string;
  transfer: string;
}

/**
 * Moves the owner's share from Atussa's balance to their connected account.
 *
 * This is the second half of **separate charges and transfers**: the renter's card is charged to the
 * platform, and this runs later, when the rental is over. A destination charge cannot do that — its
 * transfer happens at capture, which is the whole reason this exists.
 *
 * ## Always pass `sourceTransaction`
 *
 * It is the charge the money came from, and it is what makes the timing safe. Without it a transfer
 * draws on Atussa's **available** balance and is rejected outright if that balance is short — which
 * it will be, because card funds sit pending for days and automatic payouts sweep the rest. With it,
 * the transfer is tied to that charge and simply waits for those funds to settle; Stripe accepts it
 * against a pending payment. Verified against Stripe's separate-charges documentation 2026-11-10.
 *
 * So the failure mode without it is not "it errors sometimes" — it is "every payout fails until
 * someone tops up the platform balance", which looks like a Stripe outage and is not one.
 */
export const createTransfer = async (params: {
  amount: number;
  currency: string;
  destination: string;
  /** The charge id (`ch_…`) the funds came from. See above — effectively mandatory. */
  sourceTransaction?: string;
  /** Groups the charge and its transfer in Stripe's dashboard. Use the booking id. */
  transferGroup?: string;
  description?: string;
  metadata?: Record<string, string>;
  idempotencyKey?: string;
}): Promise<StripeTransfer> => {
  const payload: Record<string, unknown> = {
    amount: params.amount,
    currency: params.currency.toLowerCase(),
    destination: params.destination,
  };

  if (params.sourceTransaction) payload.source_transaction = params.sourceTransaction;
  if (params.transferGroup) payload.transfer_group = params.transferGroup;
  if (params.description) payload.description = params.description;
  if (params.metadata) payload.metadata = params.metadata;

  return stripeRequest<StripeTransfer>("POST", "/transfers", payload, params.idempotencyKey);
};

/**
 * Claws a transfer back from a connected account.
 *
 * **Under separate charges and transfers a refund does not reverse a transfer.** That is the single
 * most consequential difference from the destination-charge flow, where `reverse_transfer: true` on
 * the refund did it in one call. Refunding the renter now leaves the owner's share where it is
 * unless this is called as well.
 *
 * And it can fail: a reversal only works while the owner's balance can cover it. If they have
 * withdrawn, this returns an error and the shortfall is a real debt someone has to chase — which is
 * exactly the situation that paying owners at the *end* of a rental is designed to avoid. The
 * cancellation path therefore reverses only when the payout has already gone out, and in the normal
 * case there is nothing to reverse because nothing has left Atussa.
 */
export const reverseTransfer = async (params: {
  transferId: string;
  /** Omit to reverse the whole transfer. */
  amount?: number;
  metadata?: Record<string, string>;
  idempotencyKey?: string;
}): Promise<StripeTransferReversal> => {
  const payload: Record<string, unknown> = {};
  if (params.amount !== undefined) payload.amount = params.amount;
  if (params.metadata) payload.metadata = params.metadata;

  return stripeRequest<StripeTransferReversal>(
    "POST",
    `/transfers/${params.transferId}/reversals`,
    payload,
    params.idempotencyKey
  );
};

export const createPaymentIntent = async (params: {
  amount: number;
  currency: string;
  /**
   * Set only for a **destination charge**, where the owner's share moves at capture. Leave unset for
   * the separate-charges model, which pays the owner later through `createTransfer`.
   */
  destinationAccountId?: string;
  applicationFeeAmount?: number;
  /** Ties this charge to the transfer that will follow it. The booking id. */
  transferGroup?: string;
  /**
   * `manual` authorizes the card and takes nothing until a later capture — section 0's middle
   * window, where a booking 48 hours to 7 days out is held now and charged at −48h. Omitted
   * (Stripe's `automatic`) charges on confirmation, which is every charge today.
   *
   * **A manual intent sits at `requires_capture` and expires on its own**, in about 7 days for a
   * card. That expiry is the entire reason the window stops at 7 days rather than covering every
   * future booking: a hold taken a month ahead is dead long before anybody captures it.
   */
  captureMethod?: "automatic" | "manual";
  /**
   * ## Charging a saved card with nobody present — section 0's third window
   *
   * All four go together, and leaving any one out fails in a different way:
   *
   * - `customerId` and `paymentMethodId` say which stored card to use.
   * - `offSession: true` tells Stripe the cardholder is not here. Without it Stripe assumes it can
   *   ask them to authenticate, and the charge sits at `requires_action` forever.
   * - `confirm: true` charges it now rather than returning something for a client to confirm.
   *
   * **A declined off-session charge is normal, not exceptional.** A card saved three weeks ago may
   * have expired, been replaced, or the bank may insist on authentication it cannot get — Stripe
   * answers `authentication_required`, which means the renter has to come back and approve it. That
   * is what the 24-hour grace in `capture-due-payments` exists to catch, and it is why this path
   * must never be treated as a charge that simply works.
   */
  customerId?: string;
  paymentMethodId?: string;
  offSession?: boolean;
  confirm?: boolean;
  /**
   * Saves the card used for this charge so it can be charged again later without the renter
   * present — which is what makes the **security deposit** possible.
   *
   * A deposit is a hold placed after the rental is paid, and a hold needs a reusable payment
   * method. Without this the only card Atussa could reuse would be one saved through the separate
   * `SetupIntent` screen, which the app has not built — so the deposit would wait on that screen
   * even though the renter has just successfully paid with a perfectly good card.
   *
   * Requires `customerId`: Stripe attaches the saved card to a customer, and without one there is
   * nothing for it to belong to. Stripe shows the renter the mandate text in its own payment sheet,
   * so the consent is handled where it should be rather than by us.
   */
  setupFutureUsage?: "off_session" | "on_session";
  metadata?: Record<string, string>;
  idempotencyKey?: string;
}): Promise<StripePaymentIntent> => {
  const payload: Record<string, unknown> = {
    amount: params.amount,
    currency: params.currency.toLowerCase(),
    payment_method_types: ["card"],
  };

  // Only sent when manual: passing `automatic` explicitly is the same as Stripe's default, and a
  // request body that differs from the one every existing charge sends is a difference to explain.
  if (params.captureMethod === "manual") payload.capture_method = "manual";

  if (params.customerId) payload.customer = params.customerId;
  if (params.paymentMethodId) payload.payment_method = params.paymentMethodId;
  if (params.offSession) payload.off_session = "true";
  if (params.confirm) payload.confirm = "true";
  // Only meaningful with a customer — Stripe has nowhere to attach the card otherwise, and sending
  // it alone is an error rather than a no-op.
  if (params.setupFutureUsage && params.customerId) {
    payload.setup_future_usage = params.setupFutureUsage;
  }

  if (params.transferGroup) payload.transfer_group = params.transferGroup;

  if (params.destinationAccountId) {
    payload.transfer_data = { destination: params.destinationAccountId };
    if (params.applicationFeeAmount !== undefined && params.applicationFeeAmount > 0) {
      payload.application_fee_amount = params.applicationFeeAmount;
    }
  }

  if (params.metadata) {
    payload.metadata = params.metadata;
  }

  return stripeRequest<StripePaymentIntent>("POST", "/payment_intents", payload, params.idempotencyKey);
};

export const getPaymentIntent = async (
  paymentIntentId: string
): Promise<StripePaymentIntent> => {
  return stripeRequest<StripePaymentIntent>("GET", `/payment_intents/${paymentIntentId}`);
};

/**
 * Takes the money on an intent that was authorized with `capture_method: manual`.
 *
 * **The idempotency key is the caller's to supply and it matters here more than anywhere else.**
 * The capture job may retry — a lease can expire mid-run, a tick can overlap a slow Stripe call —
 * and a capture without a key is a second charge against the renter's card. Key it on the intent,
 * not on the attempt: unlike `createPaymentIntent`, where a per-attempt key exists so a dead intent
 * is never replayed, here replaying the original response is exactly what is wanted.
 *
 * Stripe refuses a capture on an intent that is not `requires_capture`, so a double capture answers
 * an error rather than moving money twice even without the key. The key is what makes a retried
 * capture a no-op instead of an error the job has to interpret.
 */
export const capturePaymentIntent = async (
  paymentIntentId: string,
  idempotencyKey?: string,
  /**
   * Capture **less** than was authorized, in cents. Used for a security deposit, where the hold is
   * the owner's stated amount and what is actually owed is whatever a late return and a damage
   * claim came to — usually less, sometimes nothing.
   *
   * Omitted captures the full authorization, which is right for a rental charge and wrong for a
   * deposit. Stripe releases the uncaptured remainder automatically, so a partial capture is also
   * how the renter gets the rest of their hold back without a second call.
   */
  amountToCapture?: number
): Promise<StripePaymentIntent> => {
  return stripeRequest<StripePaymentIntent>(
    "POST",
    `/payment_intents/${paymentIntentId}/capture`,
    amountToCapture !== undefined ? { amount_to_capture: amountToCapture } : {},
    idempotencyKey ?? `capture-${paymentIntentId}`
  );
};

/**
 * A Stripe Customer, which is what a saved card is attached to.
 *
 * **Only an email and a reference go to Stripe** — no name, no phone, nothing a breach of this
 * database would not already expose. `metadata.userId` is how a webhook finds its way back here,
 * and it is the only thing needed for that.
 */
export const createCustomer = async (params: {
  email?: string;
  userId: string;
}): Promise<{ id: string }> => {
  return stripeRequest<{ id: string }>(
    "POST",
    "/customers",
    {
      ...(params.email ? { email: params.email } : {}),
      metadata: { userId: params.userId },
    },
    // Keyed on the user, so a double tap cannot make two customers for one person — the same
    // reasoning as `connect-account-<userId>` on the Connect side.
    `customer-${params.userId}`
  );
};

/**
 * Starts the flow that saves a card **without charging it** — section 0's third window.
 *
 * A `SetupIntent` is not an authorization and that distinction is the whole reason this exists: an
 * authorization dies in about 7 days, so a booking a month out cannot be held. This collects the
 * card now, Stripe keeps it, and `off_session` charging takes the money at −48h.
 *
 * `usage: "off_session"` is what tells Stripe the card will later be charged with nobody present.
 * Omitting it produces a payment method that many banks then decline at charge time, which would
 * look like a card problem rather than a missing parameter.
 */
export const createSetupIntent = async (params: {
  customerId: string;
  metadata?: Record<string, string>;
  idempotencyKey?: string;
}): Promise<StripeSetupIntent> => {
  return stripeRequest<StripeSetupIntent>(
    "POST",
    "/setup_intents",
    {
      customer: params.customerId,
      payment_method_types: ["card"],
      usage: "off_session",
      ...(params.metadata ? { metadata: params.metadata } : {}),
    },
    params.idempotencyKey
  );
};

export const getSetupIntent = async (id: string): Promise<StripeSetupIntent> => {
  return stripeRequest<StripeSetupIntent>("GET", `/setup_intents/${id}`);
};

export interface StripePaymentMethod {
  id: string;
  object: string;
  type: string;
  card?: {
    brand?: string;
    last4?: string;
    exp_month?: number;
    exp_year?: number;
  };
}

/**
 * The card's own details, **read from Stripe rather than taken from the client**.
 *
 * `savePaymentMethod` used to store whatever `last4` and `brand` the app sent, which nothing
 * verified — a renter could have been shown "Visa ••••4242" for a card that was neither. Reading
 * them back from the id Stripe issued is the only version that is true.
 */
export const getPaymentMethod = async (id: string): Promise<StripePaymentMethod> => {
  return stripeRequest<StripePaymentMethod>("GET", `/payment_methods/${id}`);
};

export interface StripeSetupIntent {
  id: string;
  object: string;
  status: string;
  client_secret?: string;
  customer?: string;
  payment_method?: string;
  metadata?: Record<string, string>;
}

/**
 * Releases an authorization without taking the money.
 *
 * Used when a deferred booking is cancelled before its capture, and when the renter's 24 hours to
 * fix a failed capture run out. Cancelling a hold is the difference between a renter seeing the
 * money reappear and a renter waiting a week for an abandoned authorization to lapse on its own.
 */
export const cancelPaymentIntent = async (
  paymentIntentId: string,
  reason?: string
): Promise<StripePaymentIntent> => {
  return stripeRequest<StripePaymentIntent>(
    "POST",
    `/payment_intents/${paymentIntentId}/cancel`,
    reason ? { cancellation_reason: reason } : {},
    `cancel-${paymentIntentId}`
  );
};

export const createRefund = async (params: {
  paymentIntentId: string;
  amount?: number;
  reverseTransfer?: boolean;
  refundApplicationFee?: boolean;
  reason?: string;
  idempotencyKey?: string;
}): Promise<StripeRefund> => {
  const payload: Record<string, unknown> = {
    payment_intent: params.paymentIntentId,
  };

  if (params.amount) payload.amount = params.amount;
  if (params.reverseTransfer !== undefined) payload.reverse_transfer = params.reverseTransfer;
  if (params.refundApplicationFee !== undefined) payload.refund_application_fee = params.refundApplicationFee;
  if (params.reason) payload.reason = params.reason;

  return stripeRequest<StripeRefund>("POST", "/refunds", payload, params.idempotencyKey);
};

/**
 * Stripe Identity — section 6.1 and section 0 of the client's November 2026 brief.
 *
 * > *"Stripe Identity (ID + selfie, about 2 $ per check). ID documents stay at Stripe, not in our
 * > app (to be confirmed)."*
 *
 * That last clause is the point of using Stripe for this at all, and it is the same argument as
 * Connect: **no identity document ever reaches this database.** Stripe collects the photograph
 * and the selfie, runs the comparison and keeps the file; we store a session id and a status.
 * A breach here exposes nothing a passport scan would.
 *
 * `require_matching_selfie` is what makes it "ID + selfie" rather than a document check, and it
 * is what their two dollars buys.
 */
export interface StripeVerificationSession {
  id: string;
  status: "requires_input" | "processing" | "verified" | "canceled";
  client_secret?: string;
  /** The hosted page to send the member to. */
  url?: string;
  last_error?: { code?: string; reason?: string };
  verified_outputs?: Record<string, unknown>;
}

export const createIdentitySession = async (params: {
  userId: string;
  returnUrl?: string;
  idempotencyKey?: string;
}): Promise<StripeVerificationSession> => {
  const payload: Record<string, unknown> = {
    type: "document",
    "options[document][require_matching_selfie]": true,
    /**
     * Only our own user id, deliberately. Metadata is returned on the webhook and visible in the
     * Stripe dashboard; a name or an email in here would be identity data leaving the database
     * for no reason, which is the opposite of why this integration exists.
     */
    "metadata[userId]": params.userId,
  };
  if (params.returnUrl) payload.return_url = params.returnUrl;

  return stripeRequest<StripeVerificationSession>(
    "POST",
    "/identity/verification_sessions",
    payload,
    params.idempotencyKey
  );
};

export const getIdentitySession = async (
  sessionId: string
): Promise<StripeVerificationSession> =>
  stripeRequest<StripeVerificationSession>("GET", `/identity/verification_sessions/${sessionId}`);
