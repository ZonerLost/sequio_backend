import { NotificationRepository } from "../repository/notification.repository";
import { NotificationType } from "../models/notification.model";
import { UserModel } from "../models/user.model";
import { buildPagination } from "../helpers/pagination.helper";
import { AppError } from "../middleware/error.middleware";
import { HTTP_STATUS } from "../config/constants";
import { emitConversationUpdate } from "../socket";
import { PlatformSettingsModel } from "../models/platform-settings.model";
import { logger } from "../config/logger";
import { sendPush, fcmConfigured } from "../helpers/fcm.helper";
import { DEFAULT_LANGUAGE, formatMoney, plural, resolveLanguage, type Language, formatDateTime } from "../i18n";
import {
  renderNotification,
  type NotificationMessageKey,
} from "../i18n/notifications";

const notificationRepo = new NotificationRepository();

/**
 * Settings are read on nearly every notification, so they are cached briefly rather than fetched
 * each time. Ten seconds is short enough that an admin toggling a switch sees the effect while they
 * are still looking at the screen, and long enough that a burst of notifications is one query.
 */
const SETTINGS_TTL_MS = 10_000;
let settingsCache: { at: number; enabled: boolean; muted: Set<string> } | null = null;

export const invalidateNotificationSettingsCache = (): void => {
  settingsCache = null;
};

const loadSettings = async (): Promise<{ enabled: boolean; muted: Set<string> }> => {
  if (settingsCache && Date.now() - settingsCache.at < SETTINGS_TTL_MS) return settingsCache;
  try {
    const doc = await PlatformSettingsModel.findOne({ key: "platform" })
      .select("notifications")
      .lean();
    settingsCache = {
      at: Date.now(),
      // No settings document means nothing has been configured, which must mean "send everything".
      enabled: doc?.notifications?.enabled ?? true,
      muted: new Set(doc?.notifications?.mutedTypes ?? []),
    };
  } catch (err) {
    // Never let a settings read failure swallow a notification — fail open.
    logger.warn("Could not read notification settings; sending anyway", {
      message: (err as Error).message,
    });
    return { enabled: true, muted: new Set<string>() };
  }
  return settingsCache;
};

/**
 * The recipient's own language, and their push token, in one read.
 *
 * Both are needed on every send and both live on the same document, so this is one query rather
 * than two. A user who cannot be loaded gets English: a notification in the wrong language is a
 * complaint, a notification that never arrives is a missed booking.
 */
const recipientOf = async (
  userId: string
): Promise<{ language: Language; fcmToken?: string | null }> => {
  try {
    const user = await UserModel.findById(userId).select("language fcmToken").lean();
    return {
      language: resolveLanguage((user as { language?: unknown } | null)?.language),
      fcmToken: (user as { fcmToken?: string | null } | null)?.fcmToken ?? null,
    };
  } catch {
    return { language: DEFAULT_LANGUAGE, fcmToken: null };
  }
};

export class NotificationService {
  // Core method — used internally by other services
  async send(data: {
    userId: string;
    type: NotificationType;
    /**
     * The catalogue key. Preferred over `title`/`body`: it is what makes the notification arrive in
     * the recipient's language, and what lets the app re-render it if the reader switches language
     * later. `title`/`body` remain for anything not yet in the catalogue.
     *
     * `money` and `pluralOn` exist because **only this function knows who is reading**. A caller
     * that formatted `$120.00` or chose "étoiles" itself would have decided a language before the
     * recipient was ever looked up — and would get it wrong for every user who is not the default.
     * So amounts arrive as integer cents and plurals as a count, and both are resolved here.
     */
    i18n?: {
      key: NotificationMessageKey;
      params?: Record<string, string | number>;
      /** Parameter name → integer cents, formatted into the recipient's locale. */
      money?: Record<string, number>;
      /**
       * Parameter name → a `Date`, formatted into the recipient's locale and zone.
       *
       * Exists for precisely the reason `money` does. A caller that wrote
       * `params: { respondBy: d.toLocaleString() }` has already chosen a language — and would
       * produce "December 12, 2026 at 3:00 PM" for a French reader who should see
       * "12 décembre 2026 à 15:00". Dates arrive as `Date` and are resolved here, where the
       * recipient is known.
       */
      dates?: Record<string, Date>;
      /** Picks between two keys on a count, by the recipient's own plural rule. */
      pluralOn?: { count: number; one: NotificationMessageKey; other: NotificationMessageKey };
    };
    title?: string;
    body?: string;
    data?: Record<string, string>;
  }): Promise<void> {
    // An administrator can mute a notification type, or all of them, from the admin panel. Muting
    // means not creating the row at all: a stored-but-hidden notification would still drive unread
    // counts and reappear the moment the switch flipped back.
    const settings = await loadSettings();
    if (!settings.enabled || settings.muted.has(data.type)) return;

    const recipient = await recipientOf(data.userId);

    // Rendered here and stored rendered, because a push notification is drawn by the operating
    // system from `title`/`body` — there is no client code between us and the lock screen to
    // translate anything. The key and its parameters ride along in `data` so the app *can*
    // re-render a stored notification, which is the only way a language change reaches the rows
    // written before it.
    const messageKey = data.i18n
      ? data.i18n.pluralOn
        ? plural(data.i18n.pluralOn.count, recipient.language) === "one"
          ? data.i18n.pluralOn.one
          : data.i18n.pluralOn.other
        : data.i18n.key
      : null;

    const renderParams: Record<string, string | number> = { ...(data.i18n?.params ?? {}) };
    for (const [name, cents] of Object.entries(data.i18n?.money ?? {})) {
      renderParams[name] = formatMoney(cents, recipient.language);
    }
    for (const [name, when] of Object.entries(data.i18n?.dates ?? {})) {
      renderParams[name] = formatDateTime(when, recipient.language);
    }

    const rendered =
      data.i18n && messageKey
        ? renderNotification(messageKey, recipient.language, renderParams)
        : { title: data.title ?? "", body: data.body ?? "" };

    const payload = {
      userId: data.userId,
      type: data.type,
      title: rendered.title,
      body: rendered.body,
      data: data.i18n
        ? {
            ...(data.data ?? {}),
            // The key actually rendered, after any plural choice — so an app re-rendering this row
            // reproduces the same sentence rather than guessing the form again.
            i18nKey: messageKey ?? data.i18n.key,
            i18nLang: recipient.language,
            // One JSON string rather than a key each: `data` is a Mongo `Map` of strings, and a
            // parameter called `bookingId` would otherwise overwrite the real `bookingId` the app
            // navigates with. Amounts are the formatted ones, so the app needs no currency rules.
            i18nParams: JSON.stringify(renderParams),
          }
        : data.data,
    };

    const notification = await notificationRepo.create(payload);

    // Emit real-time notification via Socket.io
    emitConversationUpdate(data.userId, {
      type: "notification",
      notification,
    });

    // Sent the *rendered* text, not the English: the operating system draws a push itself, so this
    // is the one place where translating client-side is not an option.
    // Deliberately not awaited (DO-NOT #8) — a push is fire-and-forget and the stored row is the
    // record. `sendFCMPush` swallows everything anyway, so the `.catch` is belt and braces.
    this.sendFCMPush(data.userId, rendered.title, rendered.body, payload.data, recipient.fcmToken).catch(
      () => {}
    );
  }

  /**
   * Deliver a push, and **forget a device token that will never work again.**
   *
   * Implemented 2026-12-18, when the client supplied the Firebase service account. It was a `// TODO`
   * naming `firebase-admin` from launch until then — but that library cannot ship here (a
   * `package.json` change needs a real image build, not the crane append this repo deploys with), so
   * `fcm.helper.ts` does the same two HTTPS calls with Node's own `crypto`.
   *
   * **The dead-token branch is the operationally important half.** An uninstalled app leaves a token
   * FCM answers `UNREGISTERED` for, forever. Without clearing it, every notification to that member
   * makes a doomed HTTPS call for the life of the account and fills the log with failures that are
   * not failures. `$unset` rather than `null`, because absent is how every account that never
   * registered a device already reads (DO-NOT #13) and a `null` would be a third state meaning the
   * same thing.
   */
  private async sendFCMPush(
    userId: string,
    title: string,
    body: string,
    data?: Record<string, string>,
    // Passed in from the one read `send` already does. Looking the user up again here would be a
    // second query per notification for a field we are holding.
    knownToken?: string | null
  ): Promise<void> {
    const token =
      knownToken !== undefined
        ? knownToken
        : ((await UserModel.findById(userId).select("fcmToken").lean()) as {
            fcmToken?: string | null;
          } | null)?.fcmToken ?? null;
    if (!token) return;
    if (!fcmConfigured()) return;

    const result = await sendPush(token, title, body, data);

    if (result.tokenIsDead) {
      await UserModel.updateOne({ _id: userId }, { $unset: { fcmToken: "" } }).catch(() => {});
      logger.info("Cleared a dead FCM token", { userId, reason: result.error });
    }
  }

  async getMyNotifications(userId: string, page = 1, limit = 20) {
    const { notifications, total, unreadCount } =
      await notificationRepo.findByUser(userId, page, limit);
    return {
      notifications,
      unreadCount,
      pagination: buildPagination(total, page, limit),
    };
  }

  async markOneRead(notificationId: string, userId: string) {
    const notification = await notificationRepo.markOneRead(notificationId, userId);
    if (!notification) {
      throw new AppError("Notification not found", HTTP_STATUS.NOT_FOUND);
    }
    return notification;
  }

  async markAllRead(userId: string): Promise<void> {
    await notificationRepo.markAllRead(userId);
  }

  async deleteOne(notificationId: string, userId: string): Promise<void> {
    await notificationRepo.deleteOne(notificationId, userId);
  }

  async saveFCMToken(userId: string, token: string): Promise<void> {
    await UserModel.findByIdAndUpdate(userId, { fcmToken: token });
  }
}

// Export singleton for use across services
export const notificationService = new NotificationService();