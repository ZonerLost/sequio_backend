import { registerJob, startScheduler, stopScheduler } from "./scheduler";
import { expirePromotionsJob } from "./jobs/expire-promotions.job";
import { releaseOwnerPayoutsJob } from "./jobs/release-owner-payouts.job";
import { advanceBookingStatesJob } from "./jobs/advance-booking-states.job";
import { returnPhotoReminderJob } from "./jobs/return-photo-reminder.job";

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
   * Finds nothing until `STRIPE_CHARGE_MODEL=platform`, by design — it only acts on payments
   * recorded as platform charges, and the default is still `destination`. Read `skipped_*` on its
   * lease row before concluding it works: "released: 0" also means "every owner was refused".
   */
  registerJob(releaseOwnerPayoutsJob);
  /**
   * Writes `ready_for_handover` and `awaiting_return` — two of the eight states in section 10 that
   * the enum declared and nothing ever produced.
   */
  registerJob(advanceBookingStatesJob);
  /** Section 9's "about 30 minutes before scheduled return" photo prompt. */
  registerJob(returnPhotoReminderJob);
  await startScheduler();
};

export { stopScheduler };
