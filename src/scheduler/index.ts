import { registerJob, startScheduler, stopScheduler } from "./scheduler";
import { expirePromotionsJob } from "./jobs/expire-promotions.job";
import { releaseOwnerPayoutsJob } from "./jobs/release-owner-payouts.job";
import { advanceBookingStatesJob } from "./jobs/advance-booking-states.job";
import { returnPhotoReminderJob } from "./jobs/return-photo-reminder.job";
import { captureDuePaymentsJob } from "./jobs/capture-due-payments.job";

/**
 * The one place jobs are registered.
 *
 * Add a job here and nowhere else, so the full list of timed work on this platform is readable in a
 * single screen. Read the contract at the top of `scheduler.ts` first — the rules about idempotency
 * are not optional, because these jobs will shortly be releasing deposits and paying owners.
 *
 * Coming, and the reason this exists at all (see IMPLEMENTATION_PLAN.md):
 *   - release a security-deposit hold 24h after return when no claim was opened
 *   - the 12h / 22h / 24h inspection reminders
 *   - the 24-hour grace on a FAILED capture, after which the booking is cancelled with no penalty
 *     to the owner (their §0). `capture-due-payments` records the failure durably today and acts
 *     on it not at all, which is the half that is honest rather than the half that is finished.
 *
 * Those three all count against the **claim window**, so they wait on the deposit and claims
 * modules, which wait in turn on the client's authorization-timing decision.
 *
 * Deliberately NOT here, because the client has not asked for them: expiring an accepted booking
 * that was never paid, and auto-completing a rental neither party closed. Both are our own open
 * questions (gap 10 of CLIENT_DOCS_REVIEW.md), not requirements — and both silently end somebody's
 * booking, which is not a thing to invent on their behalf.
 */
export const initScheduler = async (): Promise<void> => {
  registerJob(expirePromotionsJob);
  /**
   * **Live since 2026-12-09**, when `STRIPE_CHARGE_MODEL=platform` was thrown. It still pays nobody
   * until an owner finishes Stripe onboarding: of 12 owners, 0 have `payoutsEnabled`, so every
   * owner is reported as `skipped_owner_payouts_not_enabled`. Read `skipped_*` on its lease row
   * before concluding it works — "released: 0" also means "every owner was refused".
   */
  registerJob(releaseOwnerPayoutsJob);
  /**
   * Writes `ready_for_handover` and `awaiting_return` — two of the eight states in section 10 that
   * the enum declared and nothing ever produced.
   */
  registerJob(advanceBookingStatesJob);
  /** Section 9's "about 30 minutes before scheduled return" photo prompt. */
  registerJob(returnPhotoReminderJob);
  /**
   * Section 0's middle window: takes the money on a booking whose card was authorized at booking
   * time, 48 hours before the rental starts.
   *
   * **This job is what makes authorizing safe.** Without it a hold would sit on the renter's card
   * and expire, and the rental would start unpaid — worse than charging at booking, which is what
   * happened before. It reads the `captureDueAt` stored when the intent was created and never
   * re-derives the window: by capture time the booking is inside 48 hours, so the window function
   * would call it `immediate` and this job would find nothing due.
   *
   * It finds nothing for a booking made inside 48 hours or more than 7 days out — those are charged
   * on confirmation — so `due: 0` is the normal reading today and not evidence of a problem.
   */
  registerJob(captureDuePaymentsJob);
  await startScheduler();
};

export { stopScheduler };
