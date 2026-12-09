import { Request, Response, NextFunction } from "express";
import { WebhookService } from "../services/webhook.service";
import { sendSuccess } from "../helpers/response.helper";
import {
  verifyStripeWebhook,
  StripeConnectAccount,
  StripePaymentIntent,
} from "../helpers/stripe.helper";
import { payoutService } from "../services/payout.service";
import { paymentService } from "../services/payment.service";
import { logger } from "../config/logger";
import { identityService } from "../services/identity.service";
import type { StripeVerificationSession } from "../helpers/stripe.helper";

const webhookService = new WebhookService();

export class WebhookController {
  /**
   * Stripe events. The signature is checked against the exact bytes Stripe signed, so this needs
   * req.rawBody (captured in app.ts) — a re-serialised body produces a different hash and would fail.
   *
   * Unknown event types are acknowledged rather than rejected: Stripe retries a non-2xx, and there is
   * nothing to retry for an event this app does not act on.
   */
  async stripe(req: Request, res: Response, next: NextFunction) {
    try {
      const raw = (req as Request & { rawBody?: Buffer }).rawBody;
      const event = verifyStripeWebhook<{ type: string; data: { object: any } }>(
        raw ?? JSON.stringify(req.body),
        req.headers["stripe-signature"] as string | undefined
      );

      if (event.type === "account.updated") {
        const applied = await payoutService.applyAccountUpdate(event.data.object as StripeConnectAccount);
        logger.info("Stripe account.updated processed", { accountId: (event.data.object as StripeConnectAccount).id, applied });
      } else if (event.type === "payment_intent.succeeded") {
        await paymentService.handlePaymentIntentSucceeded(event.data.object as StripePaymentIntent);
      } else if (event.type === "setup_intent.succeeded") {
        /**
         * A renter finished saving a card. This is the only place a saved card becomes chargeable:
         * the payment method id arrives here and nowhere else, and the card's own details are read
         * back from Stripe rather than trusted from the client.
         *
         * Idempotent on that id, because Stripe replays — without it a renter would collect the
         * same card several times.
         */
        const si = (event.data?.object ?? {}) as { id?: string };
        if (si.id) await paymentService.recordSavedCard(si.id);
      } else if (event.type === "payment_intent.payment_failed") {
        await paymentService.handlePaymentIntentFailed(event.data.object as StripePaymentIntent);
      } else if (event.type.startsWith("identity.verification_session.")) {
        /**
         * Section 6.1. **This is how a check actually completes**, not the return URL: Stripe's
         * hosted flow sends the member back before the comparison has finished, so the status
         * that matters arrives here. All four states are recorded, not only `verified` — a
         * member whose check failed needs to be told why.
         */
        await identityService.handleWebhook(
          event.data.object as StripeVerificationSession & { metadata?: { userId?: string } }
        );
      }

      sendSuccess(res, "Webhook received");
    } catch (err) {
      next(err);
    }
  }

  async revenueCat(req: Request, res: Response, next: NextFunction) {
    try {
      webhookService.verifyRevenueCatSignature(req.headers.authorization);
      await webhookService.handleRevenueCatEvent(req.body);
      sendSuccess(res, "Webhook received");
    } catch (err) {
      next(err);
    }
  }
}
