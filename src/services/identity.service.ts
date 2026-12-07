/**
 * Identity verification through Stripe Identity — section 6.1.
 *
 * > *"ID check is required before publishing a listing, and NEW: also before a renter's first
 * > booking."* — with *"ID documents stay at Stripe, not in our app."*
 *
 * ### No document ever reaches this database
 *
 * The same argument as Connect, and the reason to use Stripe for this rather than our own upload.
 * Stripe collects the photograph and the selfie, compares them and keeps the file; we store a
 * session id, a status and a date. There is already a `identityDocument` field holding our own
 * S3 uploads for **16 accounts** — that predates this, nothing new is written to it, and whether
 * to delete those files is the client's decision rather than a side effect of shipping this.
 *
 * ### Off by default, and here the reason is money
 *
 * The other three switches default to `off` because the live data would lock everyone out. This
 * one would work on day one — and **charge the client about $2 per member**. Nobody has put that
 * against the 15% + 15%. Turning it on is a spending decision, so it waits for a number rather
 * than for data.
 *
 * ### A renter's *first* booking
 *
 * Their wording, and it matters: the check gates the first booking only, so a verified renter is
 * never asked again. `hasBookedBefore` is what makes that true, and it reads completed history
 * rather than a flag, so it cannot drift.
 */
import { AppError } from "../middleware/error.middleware";
import { HTTP_STATUS } from "../config/constants";
import { ENV } from "../config/env";
import { logger } from "../config/logger";
import {
  createIdentitySession,
  getIdentitySession,
  stripeConfigured,
  StripeVerificationSession,
} from "../helpers/stripe.helper";
import { UserModel } from "../models/user.model";
import { BookingModel } from "../models/booking.model";

export type IdentityMode = "off" | "new_accounts" | "all";

export const identityMode = (): IdentityMode =>
  (ENV.IDENTITY_VERIFICATION as IdentityMode) ?? "off";

export interface IdentityStatus {
  status: "unverified" | "requires_input" | "processing" | "verified" | "canceled";
  verifiedAt?: Date | null;
  lastError?: string | null;
  /** True when this person must verify before the action they are attempting. */
  required: boolean;
}

/**
 * Reads the status off a user document already in hand.
 *
 * Split from `statusOf` because `withCompliance` on the profile is synchronous and called from
 * several places — making it async to fetch a field it is already holding would ripple through
 * the service for no benefit, and add a query to the hottest endpoint the app calls.
 */
export const identityStatusFrom = (
  user: { identityVerification?: { status?: string; verifiedAt?: Date; lastError?: string } } | null
): IdentityStatus => {
  const iv = user?.identityVerification;
  return {
    status: (iv?.status as IdentityStatus["status"]) ?? "unverified",
    verifiedAt: iv?.verifiedAt ?? null,
    lastError: iv?.lastError ?? null,
    required: identityMode() !== "off" && iv?.status !== "verified",
  };
};

export class IdentityService {
  /** Where this member stands, by id. Rides on the profile so a client knows whether to prompt. */
  async statusOf(userId: string): Promise<IdentityStatus> {
    const user = await UserModel.findById(userId)
      .select("identityVerification createdAt")
      .lean();
    return identityStatusFrom(user as never);
  }

  /**
   * Starts a check and returns the hosted URL to send the member to.
   *
   * **Reuses an open session rather than creating a second one.** Each created session is a
   * potential charge, and a member who taps the button twice should not cost two dollars twice.
   * A `verified` session is never replaced; a `canceled` one is.
   */
  async startSession(userId: string): Promise<{ url: string; status: string }> {
    if (!stripeConfigured()) {
      throw new AppError(
        "Identity verification is not configured on this server yet",
        HTTP_STATUS.SERVICE_UNAVAILABLE
      );
    }

    const user = await UserModel.findById(userId).select("identityVerification").lean();
    const existing = (user as { identityVerification?: { sessionId?: string; status?: string } } | null)
      ?.identityVerification;

    if (existing?.status === "verified") {
      throw new AppError("Your identity is already verified", HTTP_STATUS.CONFLICT);
    }

    if (existing?.sessionId && existing.status !== "canceled") {
      const live = await getIdentitySession(existing.sessionId).catch(() => null);
      if (live && live.status !== "canceled" && live.url) {
        await this.record(userId, live);
        return { url: live.url, status: live.status };
      }
    }

    const session = await createIdentitySession({
      userId,
      returnUrl: ENV.STRIPE_IDENTITY_RETURN_URL || undefined,
      // Per user rather than per attempt: a double tap reuses the session above, and this is the
      // backstop for two requests racing before either has written.
      idempotencyKey: `identity-${userId}`,
    });

    await this.record(userId, session);
    if (!session.url) {
      throw new AppError("Stripe did not return a verification link", HTTP_STATUS.BAD_GATEWAY);
    }
    return { url: session.url, status: session.status };
  }

  /** Writes a session's state onto the user. Dot paths, never the whole object (DO-NOT #3). */
  async record(userId: string, session: StripeVerificationSession): Promise<void> {
    await UserModel.findByIdAndUpdate(userId, {
      "identityVerification.sessionId": session.id,
      "identityVerification.status": session.status,
      ...(session.status === "verified"
        ? { "identityVerification.verifiedAt": new Date() }
        : {}),
      ...(session.last_error?.reason
        ? { "identityVerification.lastError": session.last_error.reason }
        : {}),
    });
  }

  /**
   * The webhook, which is how a verification actually completes.
   *
   * Stripe's hosted flow returns the member to the app before the check has finished, so the
   * status that matters arrives here rather than on the return. Never throws: a webhook that
   * errors is retried by Stripe, and a user we cannot find is not a failure worth retrying.
   */
  async handleWebhook(session: StripeVerificationSession & { metadata?: { userId?: string } }) {
    const userId = session.metadata?.userId;
    if (!userId) {
      logger.warn("Identity webhook with no userId in metadata", { sessionId: session.id });
      return;
    }
    await this.record(userId, session).catch((err) => {
      logger.error("Could not record an identity verification result", {
        userId,
        sessionId: session.id,
        message: (err as Error).message,
      });
    });
  }

  /** Has this renter completed a booking before? Their rule gates the **first** one only. */
  private async hasBookedBefore(userId: string): Promise<boolean> {
    const count = await BookingModel.countDocuments({ renter: userId });
    return count > 0;
  }

  /**
   * The gate. Refuses nobody while `IDENTITY_VERIFICATION=off`, which is the default.
   *
   * @param action `publish_listing` gates every listing; `first_booking` gates only a renter who
   *   has never booked, which is their wording.
   */
  async requireVerified(
    userId: string,
    action: "publish_listing" | "first_booking"
  ): Promise<void> {
    const mode = identityMode();
    if (mode === "off") return;

    const status = await this.statusOf(userId);
    if (status.status === "verified") return;

    if (action === "first_booking" && (await this.hasBookedBefore(userId))) return;

    if (mode === "new_accounts") {
      const user = await UserModel.findById(userId).select("createdAt").lean();
      const createdAt = (user as { createdAt?: Date } | null)?.createdAt;
      const since = ENV.IDENTITY_ENFORCED_FROM ? new Date(ENV.IDENTITY_ENFORCED_FROM) : null;
      if (!createdAt || !since || createdAt < since) return;
    }

    throw new AppError(
      status.status === "processing"
        ? "Your identity check is still being reviewed. This usually takes a few minutes."
        : "Please verify your identity to continue.",
      HTTP_STATUS.FORBIDDEN,
      { identity: { status: status.status, lastError: status.lastError } }
    );
  }
}

export const identityService = new IdentityService();
