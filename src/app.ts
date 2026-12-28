import express from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import swaggerUi from "swagger-ui-express";
import "express-async-errors";
import { ENV } from "./config/env";
import { logger } from "./config/logger";
import { swaggerSpec } from "./config/swagger";
import routes from "./routes/index";
import payoutPages from "./routes/payout-pages.routes";
import { errorHandler, notFound } from "./middleware/error.middleware";

const app = express();

// Trust proxy for App Runner / load balancer
app.set('trust proxy', 1);
// ─── Core Middleware ───────────────────────────────────────
app.use(helmet({ contentSecurityPolicy: false }));
app.use(
  cors({
    origin: "*",
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);
app.use(
  express.json({
    limit: "10mb",
    // Stripe signs the exact bytes it sent, so the parsed body cannot be used to verify a signature.
    // Kept for webhook paths only, to avoid holding a second copy of every request body in memory.
    verify: (req, _res, buf) => {
      if (req.url?.includes("/webhooks/")) {
        (req as typeof req & { rawBody?: Buffer }).rawBody = Buffer.from(buf);
      }
    },
  })
);
app.use(express.urlencoded({ extended: true }));
app.use(
  morgan("combined", {
    stream: { write: (msg) => logger.info(msg.trim()) },
  })
);

/**
 * ─── Rate limiting ──────────────────────────────────────────────────────────────────────────────
 *
 * **Counted per authenticated user where we know one, and only per IP otherwise.**
 *
 * It was per IP alone, which is wrong for a mobile API in a specific and damaging way: a shared
 * Wi-Fi or a carrier NAT puts hundreds of unrelated members in one bucket, so the limit is spent by
 * whoever is busiest and everyone else is refused. The app team hit it on 2026-12-22 with **one
 * phone** sitting in a chat thread — their polling spent ~17 requests a minute, exhausted 100 in 15
 * minutes, and then got `429` on *everything*, **including the token refresh and the push-token
 * registration**. That is the failure that matters: a client which cannot refresh cannot recover,
 * so a rate limit became a sign-out.
 *
 * The user id is read from the JWT **without trusting it for anything but bucketing**. It is not an
 * authorisation decision — a forged token buys a different counter, nothing more — so an unverified
 * decode is appropriate here and `authenticate` still does the real check downstream. Verifying
 * would mean a signature check on every request before the router, for no security gain.
 *
 * **Two endpoints are exempt**, both named by the app team, and both for the same reason: they are
 * how a client gets *out* of trouble. Refusing a token refresh turns a throttle into a logout, and
 * refusing `fcm-token` leaves a device permanently unreachable by push because registration is
 * retried rarely. Neither is expensive and neither is a useful attack surface — login and
 * registration are **not** exempt and keep the stricter IP bucket.
 */
/** Paths a throttled client needs in order to stop being throttled. */
const RATE_LIMIT_EXEMPT = ["/auth/refresh-token", "/users/fcm-token"];

const limiter = rateLimit({
  windowMs: ENV.RATE_LIMIT_WINDOW_MS,
  max: ENV.RATE_LIMIT_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many requests, please try again later",
  },
  keyGenerator: (req) => {
    const header = req.headers.authorization;
    if (header?.startsWith("Bearer ")) {
      try {
        const body = header.slice(7).split(".")[1];
        if (body) {
          const claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as {
            userId?: string;
            id?: string;
            sub?: string;
          };
          const id = claims.userId ?? claims.id ?? claims.sub;
          // Prefixed, so a user id can never collide with an IP in the same keyspace.
          if (id) return `u:${id}`;
        }
      } catch {
        // A token we cannot read is not an error here — fall through to the IP bucket.
      }
    }
    return `ip:${ipKeyGenerator(req.ip ?? "")}`;
  },
  skip: (req) =>
    RATE_LIMIT_EXEMPT.some((path) => req.path === path || req.path.endsWith(path)),
});


app.use("/api", limiter);

// ─── Swagger Docs ──────────────────────────────────────────
app.use(
  "/api-docs",
  swaggerUi.serve,
  swaggerUi.setup(swaggerSpec, {
    customSiteTitle: "Atussa API Docs",
    customCss: `.swagger-ui .topbar { background-color: #00b4a6; }`,
    swaggerOptions: {
      persistAuthorization: true,
      displayRequestDuration: true,
      filter: true,
      tryItOutEnabled: true,
    },
  })
);

app.get("/api-docs.json", (_, res) => {
  res.setHeader("Content-Type", "application/json");
  res.send(swaggerSpec);
});

// ─── API Routes ────────────────────────────────────────────
app.use(`/api/${ENV.API_VERSION}`, routes);

// Browser pages Stripe returns owners to after Connect onboarding — not API resources, so no prefix.
app.use("/payouts", payoutPages);

// ─── Error Handling ────────────────────────────────────────
app.use(notFound);
app.use(errorHandler);

export default app;