import { registerJob, startScheduler, stopScheduler } from "./scheduler";
import { expirePromotionsJob } from "./jobs/expire-promotions.job";
import { releaseOwnerPayoutsJob } from "./jobs/release-owner-payouts.job";
import { advanceBookingStatesJob } from "./jobs/advance-booking-states.job";
import { returnPhotoReminderJob } from "./jobs/return-photo-reminder.job";
import { captureDuePaymentsJob } from "./jobs/capture-due-payments.job";
import { expireUnpaidCapturesJob } from "./jobs/expire-unpaid-captures.job";
import { placeDepositHoldsJob } from "./jobs/place-deposit-holds.job";
import { releaseDepositHoldsJob } from "./jobs/release-deposit-holds.job";
import { escalateNotReturnedJob } from "./jobs/escalate-not-returned.job";
import { inspectionRemindersJob } from "./jobs/inspection-reminders.job";

/**
 * The one place jobs are registered.
 *
 * Add a job here and nowhere else, so the full list of timed work on this platform is readable in a
 * single screen. Read the contract at the top of `scheduler.ts` first — the rules about idempotency
 * are not optional, because these jobs will shortly be releasing deposits and paying owners.
 *
 * Coming, and the reason this exists at all (see IMPLEMENTATION_PLAN.md):
 *   - the 12h / 22h / 24h inspection reminders
 *   - a SetupIntent for the third charge window, so a booking more than 7 days out can save a card
 *     rather than being charged at booking time as it still is.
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
  /**
   * The other half of a failed capture: their §0's *"give them 24 hours, then cancel with no
   * penalty to the owner"*.
   *
   * **This is the only job here that ends something somebody was expecting**, so its guards matter
   * more than its action: the grace must have genuinely run out, the payment must still be unpaid,
   * the booking must still be live, and the hold is released before the booking is closed. It
   * writes no owner-cancellation row and no strike — the owner did not choose this, and the absence
   * of the row is what makes "no penalty" true by construction rather than by a flag somebody can
   * forget.
   */
  registerJob(expireUnpaidCapturesJob);
  /**
   * Section 2: holds the security deposit once a booking is paid.
   *
   * **A job rather than a call after each payment**, because a booking becomes `paid` in six
   * places — three in `payment.service.ts` and three in `capture-due-payments` — and hanging the
   * hold off each is the "second list of call sites to keep in step" problem that keeps biting
   * here. One that forgets is a rental with no deposit behind it and nothing saying so. The cost is
   * up to fifteen minutes between payment and hold, which is the right trade.
   *
   * It reports `noDeposit` for most bookings today: only 3 of 28 listings carry an owner-set
   * amount, so `placed: 0` is the normal reading and not evidence of a problem.
   */
  registerJob(placeDepositHoldsJob);
  /**
   * Releases the deposit when nothing was claimed — the half the renter actually feels. Without it
   * a hold sits on their card until the bank quietly drops it, which from their side looks exactly
   * like Atussa keeping the money.
   *
   * **An open dispute blocks it**, which is where claims live now that the client has confirmed
   * claims are part of the existing Disputes section. Releasing a hold while a claim is live would
   * settle the case in the renter's favour before anybody decided anything.
   */
  registerJob(releaseDepositHoldsJob);
  /**
   * Section 3: 24 hours after an item is reported missing, block the renter from renting and settle
   * the deposit for what the late-fee ladder says is owed.
   *
   * **The most consequential job here** — it takes money and stops somebody using the product, on a
   * timer, with no human looking. So it does the smallest version of each thing their brief asks
   * for: blocked from renting rather than banned (§7.4 made closing an account a recorded human
   * decision, and this is neither), and the deposit settled for what is *owed* rather than for the
   * whole hold. A renter two days late on a $25/day item owes two days, not the $200 their owner
   * happened to ask for.
   *
   * An item that turned up in the meantime is skipped, checked in the claim filter — blocking
   * somebody over an item already back is the worst outcome available here.
   */
  registerJob(escalateNotReturnedJob);

  /**
   * Section 9's inspection reminders: 12, 22 and 24 hours into the owner's window to inspect a
   * returned item and report a problem. The three that `return-photo-reminder` was written beside
   * and could not include, because they count against the claim window.
   *
   * The clock is `returned.at`, which — unlike `startDate` and `endDate` — is a real instant, so
   * this is the one deadline in the codebase that needs no zone and no clock source.
   *
   * A live dispute silences all three: an owner who has opened a claim has already reported a
   * problem, and nudging them to do it again is the platform ignoring what it was told. A stage
   * whose moment has passed lapses instead of firing late, because "you have 12 hours left" does
   * not go stale, it goes false.
   */
  registerJob(inspectionRemindersJob);
  await startScheduler();
};

export { stopScheduler };
