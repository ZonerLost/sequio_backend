import { Router } from "express";
import authRoutes from "./auth.routes";
import userRoutes from "./user.routes";
import itemRoutes from "./item.routes";
import bookingRoutes from "./booking.routes";
import reviewRoutes from "./review.routes";
import chatRoutes from "./chat.routes";
import ecoRoutes from "./eco.routes";
import notificationRoutes from "./notification.routes";
import disputeRoutes from "./dispute.routes";
import paymentRoutes from "./payment.routes";
import dashboardRoutes from "./dashboard.routes";
import adminRoutes from "./admin.routes";
import webhookRoutes from "./webhook.routes";
import legalRoutes from "./legal.routes";

const router = Router();

router.get("/health", (_, res) => {
  res.json({
    success: true,
    message: "Zonerlost API is running",
    timestamp: new Date().toISOString(),
    version: "1.0.0",
  });
});

/**
 * The languages a user may actually choose.
 *
 * **This used to list fifteen** — Arabic, Hindi, Urdu, Japanese and the rest — none of which has a
 * single translated string anywhere in this platform, while `User.language` is typed `"en" | "fr"`
 * and the validator accepted any string at all. A settings screen built from that list offers a
 * choice the server cannot honour, and the user who picks Japanese gets English with no
 * explanation.
 *
 * The client's own localization document (section 23) shows a four-language picker — English,
 * French, Spanish, Portuguese. Only French was supplied, so only French exists. Adding a language
 * here is a promise: make the catalogue in `src/i18n` complete first and `tsc` will agree with you.
 */
router.get("/languages", (_, res) => {
  res.json({
    success: true,
    message: "Supported languages retrieved",
    data: [
      { code: "en", label: "English", nativeLabel: "English" },
      { code: "fr", label: "French", nativeLabel: "Français" },
    ],
  });
});

router.use("/auth", authRoutes);
router.use("/users", userRoutes);
router.use("/items", itemRoutes);
router.use("/bookings", bookingRoutes);
router.use("/reviews", reviewRoutes);
router.use("/chats", chatRoutes);
router.use("/eco", ecoRoutes);
router.use("/notifications", notificationRoutes);
router.use("/disputes", disputeRoutes);
router.use("/payments", paymentRoutes);
router.use("/dashboard", dashboardRoutes);
router.use("/admin", adminRoutes);
router.use("/legal", legalRoutes);
router.use("/webhooks", webhookRoutes);
export default router;