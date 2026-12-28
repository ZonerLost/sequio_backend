/**
 * Every notification this server writes, in both languages.
 *
 * One table rather than strings scattered through `notification.triggers.ts`, for a reason that is
 * about translation rather than tidiness: the client's localization document arrives as a list of
 * English strings with their French beside them, and the only way to answer "is everything
 * translated?" is to have every string in one place to count. `npm run lint` fails if a key is
 * missing a language, so a new notification cannot ship English-only by accident.
 *
 * **Where the French came from.** Two of these are the client's own words, supplied in section 21
 * of *Atussa French UI Translations* and copied here character for character — `booking_request`
 * and `booking_cancelled`. The rest are ours, written to their approved vocabulary (section 25:
 * *objet*, *annonce*, *location*, *Mes versements*, *Ramassage*) because their document covers only
 * what appeared in two demonstration videos and explicitly asks us to *"prepare notification
 * strings for approvals, declines, rental start/end, return reminders, claims, and refunds"*.
 * `FRENCH_SOURCE` below records which is which, and `scripts/i18n-run.cjs` prints the ones awaiting
 * their approval — do not let that list quietly become the permanent state of affairs.
 *
 * **Conventions, so a translator reading this sees one voice:**
 *
 * - An item title is wrapped in French guillemets with ordinary spaces — `« {itemTitle} »` — which
 *   is exactly how the client wrote it in their own supplied string. English uses `"{itemTitle}"`.
 * - Plural forms are two keys, `.one` and `.other`, chosen by `plural()`. French and English
 *   disagree about zero, which is why that helper exists rather than a `=== 1` at the call site.
 * - Amounts and dates arrive **already formatted** through `formatMoney` / `formatDate`, so the
 *   catalogue never sees cents and never concatenates a currency symbol.
 */
import type { Language } from "./index";
import { interpolate } from "./index";

export interface Message {
  title: string;
  body: string;
}

type MessageSet = Record<Language, Message>;

/**
 * Whether the French side of a key is the client's own text or ours awaiting approval.
 *
 * Deliberately a separate map rather than a field inside each entry: it is provenance, not content,
 * and it will empty out when the client signs off. Anything not listed here is ours.
 */
export const FRENCH_SOURCE: Record<string, "client" | "ours"> = {
  booking_request: "client",
  instant_booking_owner: "ours",
  deposit_released: "ours",
  deposit_settled: "ours",
  item_not_returned: "ours",
  claim_opened: "ours",
  claim_response_received: "ours",
  claim_decided: "ours",
  inspection_reminder_12h: "ours",
  inspection_reminder_22h: "ours",
  inspection_window_closed_owner: "ours",
  inspection_window_closed_renter: "ours",
  extension_requested: "ours",
  extension_approved: "ours",
  extension_declined: "ours",
  capture_failed: "ours",
  payment_captured: "ours",
  booking_cancelled_unpaid: "ours",
  booking_cancelled_unpaid_owner: "ours",
  booking_cancelled: "client",
};

export const NOTIFICATION_MESSAGES = {
  /** Client-supplied, section 21. Do not reword without asking them. */
  booking_request: {
    en: {
      title: "New Booking Request",
      body: `{renterName} has requested to rent your "{itemTitle}"`,
    },
    fr: {
      title: "Nouvelle demande de réservation",
      body: "{renterName} souhaite louer ton objet « {itemTitle} ».",
    },
  },

  /**
   * An instant listing was booked. The owner is informed, not asked — there is nothing for them to
   * accept, so the wording must not imply a decision is waiting.
   */
  instant_booking_owner: {
    en: {
      title: "Your item has been booked",
      body: `{renterName} booked your "{itemTitle}". It was confirmed automatically, because this listing accepts instant bookings.`,
    },
    fr: {
      title: "Ton objet a été réservé",
      body:
        "{renterName} a réservé ton objet « {itemTitle} ». La réservation a été confirmée " +
        "automatiquement, car cette annonce accepte les réservations instantanées.",
    },
  },

  /**
   * A card declined 48 hours before the rental. The renter has 24 hours to fix it before the
   * booking is cancelled — their §0 — so the message has to say what to do and by when, not just
   * that something went wrong.
   */
  capture_failed: {
    en: {
      title: "Payment problem",
      body: `We could not take the payment for "{itemTitle}". Please update your card within 24 hours or the booking will be cancelled.`,
    },
    fr: {
      title: "Problème de paiement",
      body:
        "Nous n'avons pas pu prélever le paiement pour « {itemTitle} ». Mets à jour ta carte dans " +
        "les 24 heures, sinon la réservation sera annulée.",
    },
  },

  /**
   * **The hold was captured.** Told to the renter, because they were last told their card was
   * *held* — possibly a week earlier — and money then leaves their account on a schedule they
   * cannot see. The app team found no such notification for the 2026-12-21 capture and asked
   * whether one was meant to exist: it was not, and it should.
   *
   * Says the amount and that nothing further is owed, because the question a renter actually has on
   * seeing the charge is "is this the whole of it, or is more coming".
   */
  payment_captured: {
    en: {
      title: "Payment complete",
      body: `We've taken the {amount} payment for "{itemTitle}". Your rental is fully paid — nothing more is owed.`,
    },
    fr: {
      title: "Paiement effectué",
      body:
        "Nous avons prélevé le paiement de {amount} pour « {itemTitle} ». Ta location est " +
        "entièrement payée, tu n'as plus rien à régler.",
    },
  },

  /** The 24 hours ran out. Told to the renter, whose card it was. */
  booking_cancelled_unpaid: {
    en: {
      title: "Booking cancelled",
      body: `Your booking for "{itemTitle}" was cancelled because the payment could not be taken. Any hold on your card has been released.`,
    },
    fr: {
      title: "Réservation annulée",
      body:
        "Ta réservation pour « {itemTitle} » a été annulée parce que le paiement n'a pas pu être " +
        "prélevé. Toute retenue sur ta carte a été libérée.",
    },
  },

  /**
   * The same event told to the owner, and deliberately a different sentence: the owner needs to
   * know their dates are free again, and must not be left thinking they did something wrong.
   */
  booking_cancelled_unpaid_owner: {
    en: {
      title: "A booking was cancelled",
      body: `The booking for "{itemTitle}" was cancelled because the renter's payment could not be taken. Your dates are free again, and this does not count against you.`,
    },
    fr: {
      title: "Une réservation a été annulée",
      body:
        "La réservation pour « {itemTitle} » a été annulée parce que le paiement du locataire n'a " +
        "pas pu être prélevé. Tes dates sont de nouveau libres, et cela ne compte pas contre toi.",
    },
  },

  /**
   * The deposit hold was released. Worth telling the renter explicitly: a hold the bank drops
   * quietly a week later is, from their side, indistinguishable from Atussa keeping their money.
   *
   * `money` rather than `params` for the amount, so it is formatted in the recipient's own locale —
   * `200,00 $` in French, with the non-breaking space before the symbol.
   */
  deposit_released: {
    en: {
      title: "Deposit released",
      body: `The {amount} hold for "{itemTitle}" has been released. It may take a few days for your bank to show it.`,
    },
    fr: {
      title: "Dépôt libéré",
      body:
        "La retenue de {amount} pour « {itemTitle} » a été libérée. Ta banque peut prendre " +
        "quelques jours à l'afficher.",
    },
  },

  /**
   * The deposit was settled: some of it taken, the rest freed.
   *
   * Says **both** numbers, because a renter told only "we took $40" does not know whether the other
   * $160 is coming back. The reason is included for the same purpose — a charge against a deposit
   * with no explanation is the kind of thing that becomes a chargeback.
   */
  deposit_settled: {
    en: {
      title: "Deposit settled",
      body: `{amount} was taken from your deposit for "{itemTitle}" ({reason}). {released} has been released.`,
    },
    fr: {
      title: "Dépôt réglé",
      body:
        "{amount} a été prélevé de ton dépôt pour « {itemTitle} » ({reason}). {released} a été " +
        "libéré.",
    },
  },

  /**
   * The owner has reported the item as not returned, and the renter has a stated number of hours
   * before their account is blocked and the deposit settled.
   *
   * **It says what to do and by when**, because the whole purpose of this message is to get the item
   * back. "Your account will be blocked" with no action attached is a threat; "return it or contact
   * the owner, within 24 hours" is a prompt.
   */
  item_not_returned: {
    en: {
      title: "Please return the item",
      body: `The owner reported that "{itemTitle}" has not been returned. Please return it or contact them within {hours} hours, or your account will be blocked from renting and your deposit may be charged.`,
    },
    fr: {
      title: "Merci de retourner l'objet",
      body:
        "Le propriétaire a signalé que « {itemTitle} » n'a pas été retourné. Retourne-le ou " +
        "contacte-le dans les {hours} heures, sinon ton compte sera bloqué pour la location et ton " +
        "dépôt pourra être prélevé.",
    },
  },

  /**
   * The renter wants longer. Told to the **owner**, with what they would earn rather than what the
   * renter would pay — those are different numbers and the owner's is the one they are deciding on.
   */
  /**
   * Section 9's inspection window, halfway through. To the **owner** — they are the one who
   * inspects and the only one who can report a problem.
   */
  /**
   * Section 4: a claim has been raised against this person. Carries the reply deadline, because the
   * one thing they must know is that silence has a cost.
   */
  claim_opened: {
    en: {
      title: "A claim was raised",
      body: `A claim has been raised about "{itemTitle}". You have until {respondBy} to give your side.`,
    },
    fr: {
      title: "Une réclamation a été déposée",
      body:
        "Une réclamation a été déposée au sujet de " +
        "« {itemTitle} ». Tu as jusqu'au {respondBy} pour donner ta version.",
    },
  },

  /** The other side answered. To the claimant, so they know it is with Atussa now. */
  claim_response_received: {
    en: {
      title: "They answered your claim",
      body: "The other party has answered your claim. Atussa will review both sides and decide.",
    },
    fr: {
      title: "Réponse à ta réclamation",
      body:
        "L'autre partie a répondu à ta réclamation. Atussa va examiner les deux " +
        "versions et trancher.",
    },
  },

  /**
   * Decided. Sent to **both** parties with the same words, deliberately: a decision described one
   * way to the winner and another to the loser is how two people come away with two different
   * understandings of the same ruling. The detail is on the claim screen.
   */
  claim_decided: {
    en: {
      title: "Your claim has been decided",
      body: `Atussa has decided the claim about "{itemTitle}". Open it to see the outcome and the reasoning.`,
    },
    fr: {
      title: "Ta réclamation a été tranchée",
      body:
        "Atussa a tranché la réclamation concernant " +
        "« {itemTitle} ». Ouvre-la pour voir la décision et les motifs.",
    },
  },

  inspection_reminder_12h: {
    en: {
      title: "Checked it over yet?",
      body: `You have about 12 hours left to inspect "{itemTitle}" and report any problem.`,
    },
    fr: {
      title: "Tu l'as inspecté ?",
      body:
        "Il te reste environ 12 heures pour inspecter « {itemTitle} » et signaler un " +
        "problème.",
    },
  },

  /** Two hours left. The last useful nudge, so it says what happens when the window shuts. */
  inspection_reminder_22h: {
    en: {
      title: "Last chance to report a problem",
      body: `About 2 hours left to report a problem with "{itemTitle}". After that it counts as accepted.`,
    },
    fr: {
      title: "Dernière chance de signaler un problème",
      body:
        "Il te reste environ 2 heures pour signaler un problème avec « {itemTitle} ». " +
        "Ensuite, l'objet sera considéré comme accepté.",
    },
  },

  /** The window has shut. To the owner: you can no longer report. */
  inspection_window_closed_owner: {
    en: {
      title: "Inspection window closed",
      body: `The 24 hours to report a problem with "{itemTitle}" have passed.`,
    },
    fr: {
      title: "Période d'inspection terminée",
      body: "Les 24 heures pour signaler un problème avec « {itemTitle} » sont écoulées.",
    },
  },

  /**
   * The same moment, to the **renter**: nothing was reported.
   *
   * It deliberately says nothing about when the deposit is released. That runs on its own clock —
   * the rental's end plus three days, not this window — and promising a release here would be a
   * date we have not committed to.
   */
  inspection_window_closed_renter: {
    en: {
      title: "No problem reported",
      body: `The owner reported no problem with "{itemTitle}". Thanks for taking care of it.`,
    },
    fr: {
      title: "Aucun problème signalé",
      body:
        "Le propriétaire n'a signalé aucun problème avec « {itemTitle} ». Merci d'en avoir " +
        "pris soin.",
    },
  },

  extension_requested: {
    en: {
      title: "Extension requested",
      body: `Your renter wants {days} more day(s) with "{itemTitle}". You would earn {earnings}.`,
    },
    fr: {
      title: "Prolongation demandée",
      body:
        "Ton locataire souhaite garder « {itemTitle} » {days} jour(s) de plus. Tu gagnerais " +
        "{earnings}.",
    },
  },

  /** Approved. The renter is told what it costs them, which is the number they care about. */
  extension_approved: {
    en: {
      title: "Extension approved",
      body: `The owner approved {days} more day(s) with "{itemTitle}". The extra {amount} will be charged.`,
    },
    fr: {
      title: "Prolongation acceptée",
      body:
        "Le propriétaire a accepté {days} jour(s) de plus pour « {itemTitle} ». Le montant " +
        "supplémentaire de {amount} sera prélevé.",
    },
  },

  /**
   * Declined, **with the owner's reason**. A renter planning around the answer and refused in
   * silence will ask support; refused with a reason, they return the item on time.
   */
  extension_declined: {
    en: {
      title: "Extension declined",
      body: `The owner cannot extend "{itemTitle}": {note}. Please return it as originally agreed.`,
    },
    fr: {
      title: "Prolongation refusée",
      body:
        "Le propriétaire ne peut pas prolonger « {itemTitle} » : {note}. Merci de le retourner " +
        "comme prévu.",
    },
  },

  booking_accepted: {
    en: {
      title: "Booking Accepted!",
      body: `Your booking request for "{itemTitle}" has been accepted`,
    },
    fr: {
      title: "Réservation confirmée!",
      body: "Ta demande de réservation pour « {itemTitle} » a été acceptée.",
    },
  },

  booking_declined: {
    en: {
      title: "Booking Declined",
      body: `Your booking request for "{itemTitle}" was declined`,
    },
    fr: {
      title: "Réservation refusée",
      body: "Ta demande de réservation pour « {itemTitle} » a été refusée.",
    },
  },

  /** Client-supplied, section 21. */
  booking_cancelled: {
    en: {
      title: "Booking Cancelled",
      body: `{renterName} cancelled the booking for "{itemTitle}"`,
    },
    fr: {
      title: "Réservation annulée",
      body: "{renterName} a annulé la réservation de « {itemTitle} ».",
    },
  },

  booking_cancelled_by_admin: {
    en: {
      title: "Booking Cancelled by Support",
      body: `The booking for "{itemTitle}" was cancelled by Atussa support: {reason}`,
    },
    fr: {
      title: "Réservation annulée par le soutien",
      body: "La réservation pour « {itemTitle} » a été annulée par le soutien Atussa : {reason}",
    },
  },

  owner_cancelled_refunded: {
    en: {
      title: "Booking cancelled by the owner",
      body: `The owner cancelled your booking for "{itemTitle}": {explanation}. You have been refunded in full.`,
    },
    fr: {
      title: "Réservation annulée par le propriétaire",
      body:
        "Le propriétaire a annulé ta réservation pour « {itemTitle} » : {explanation}. " +
        "Tu as été remboursé intégralement.",
    },
  },

  owner_cancelled_pending: {
    en: {
      title: "Booking cancelled by the owner",
      body: `The owner cancelled your booking for "{itemTitle}": {explanation}. Your refund is being processed and support has been notified.`,
    },
    fr: {
      title: "Réservation annulée par le propriétaire",
      body:
        "Le propriétaire a annulé ta réservation pour « {itemTitle} » : {explanation}. " +
        "Ton remboursement est en cours de traitement et le soutien a été avisé.",
    },
  },

  owner_strike_warning: {
    en: {
      title: "Cancellation recorded",
      body: "Cancelling a confirmed booking affects the renter's plans. Repeated cancellations within 90 days can stop you receiving new bookings.",
    },
    fr: {
      title: "Annulation enregistrée",
      body:
        "Annuler une réservation confirmée bouscule les plans du locataire. Des annulations répétées " +
        "sur une période de 90 jours peuvent t'empêcher de recevoir de nouvelles réservations.",
    },
  },

  owner_strike_final_warning: {
    en: {
      title: "Cancellation recorded",
      body: "This is your second cancellation in 90 days. A third within the same period will temporarily stop you receiving new bookings.",
    },
    fr: {
      title: "Annulation enregistrée",
      body:
        "Il s'agit de ta deuxième annulation en 90 jours. Une troisième dans la même période " +
        "t'empêchera temporairement de recevoir de nouvelles réservations.",
    },
  },

  owner_strike_suspension: {
    en: {
      title: "Your listings are temporarily suspended",
      body: "This is your third cancellation in 90 days, so you cannot receive new bookings for {suspensionDays} days. Contact support if you believe this is wrong — every cancellation is reviewed.",
    },
    fr: {
      title: "Tes annonces sont temporairement suspendues",
      body:
        "Il s'agit de ta troisième annulation en 90 jours : tu ne peux plus recevoir de " +
        "nouvelles réservations pendant {suspensionDays} jours. Communique avec le soutien si tu " +
        "crois qu'il y a erreur — chaque annulation est révisée.",
    },
  },

  booking_completed: {
    en: {
      title: "Rental Completed",
      body: `Your rental of "{itemTitle}" is complete. Leave a review!`,
    },
    fr: {
      title: "Location terminée",
      body: "Ta location de « {itemTitle} » est terminée. Laisse une évaluation!",
    },
  },

  review_received_one: {
    en: { title: "New Review", body: "{reviewerName} gave you a {rating}-star review" },
    fr: {
      title: "Nouvelle évaluation",
      body: "{reviewerName} t'a donné une évaluation de {rating} étoile.",
    },
  },

  review_received_other: {
    en: { title: "New Review", body: "{reviewerName} gave you a {rating}-star review" },
    fr: {
      title: "Nouvelle évaluation",
      body: "{reviewerName} t'a donné une évaluation de {rating} étoiles.",
    },
  },

  message_received: {
    en: { title: "New Message", body: "{senderName} sent you a message" },
    fr: { title: "Nouveau message", body: "{senderName} t'a envoyé un message." },
  },

  return_time_disputed: {
    en: {
      title: "Return time contested",
      body: "The other party disagrees with the recorded return time: {reason}",
    },
    fr: {
      title: "Heure de retour contestée",
      body: "L'autre partie conteste l'heure de retour enregistrée : {reason}",
    },
  },

  return_photo_reminder: {
    en: {
      title: "Time to photograph the item",
      body: `You are due to return "{itemTitle}" soon. Take a few photos of it first — they are what settles any disagreement about its condition.`,
    },
    fr: {
      title: "Prends des photos de l'objet",
      body:
        "Tu dois bientôt retourner « {itemTitle} ». Prends d'abord quelques photos : ce sont " +
        "elles qui trancheront tout désaccord sur son état.",
    },
  },

  refund_requested: {
    en: {
      title: "Refund requested",
      body: `{renterName} is asking for {amount} back on "{itemTitle}". You can approve part of it, all of it, or decline.`,
    },
    fr: {
      title: "Demande de remboursement",
      body:
        "{renterName} demande un remboursement de {amount} pour « {itemTitle} ». Tu peux " +
        "approuver la totalité, une partie, ou refuser.",
    },
  },

  refund_approved_full: {
    en: {
      title: "Refund approved",
      body: `The owner approved your {amount} refund for "{itemTitle}". It will appear on your original payment method.`,
    },
    fr: {
      title: "Remboursement approuvé",
      body:
        "Le propriétaire a approuvé ton remboursement de {amount} pour « {itemTitle} ». Le montant " +
        "sera porté au mode de paiement utilisé.",
    },
  },

  refund_approved_partial: {
    en: {
      title: "Refund approved",
      body: `The owner approved {amount} of your refund request for "{itemTitle}". It will appear on your original payment method.`,
    },
    fr: {
      title: "Remboursement approuvé",
      body:
        "Le propriétaire a approuvé {amount} de ta demande de remboursement pour « {itemTitle} ». " +
        "Le montant sera porté au mode de paiement utilisé.",
    },
  },

  refund_declined_with_note: {
    en: {
      title: "Refund declined",
      body: `The owner declined your refund request for "{itemTitle}": {note}`,
    },
    fr: {
      title: "Remboursement refusé",
      body: "Le propriétaire a refusé ta demande de remboursement pour « {itemTitle} » : {note}",
    },
  },

  refund_declined: {
    en: {
      title: "Refund declined",
      body: `The owner declined your refund request for "{itemTitle}".`,
    },
    fr: {
      title: "Remboursement refusé",
      body: "Le propriétaire a refusé ta demande de remboursement pour « {itemTitle} ».",
    },
  },

  /**
   * The four cancellation settlements.
   *
   * These say what happened to the money, so they are the ones a mistranslation costs real support
   * time on. `{hours}` is already rounded by the caller and every amount is pre-formatted.
   */
  cancellation_settlement_unpaid: {
    en: { title: "Cancelled: {itemTitle}", body: "The booking was not paid for, so no money changes hands." },
    fr: {
      title: "Annulée : « {itemTitle} »",
      body: "La réservation n'avait pas été payée : aucun montant n'est échangé.",
    },
  },

  cancellation_settlement_full: {
    en: {
      title: "Cancelled: {itemTitle}",
      body: "It was cancelled more than 48 hours before the start, so the renter is refunded in full ({paid}) and you keep nothing.",
    },
    fr: {
      title: "Annulée : « {itemTitle} »",
      body:
        "L'annulation a eu lieu plus de 48 heures avant le début : le locataire est remboursé " +
        "intégralement ({paid}) et tu ne conserves rien.",
    },
  },

  cancellation_settlement_partial: {
    en: {
      title: "Cancelled: {itemTitle}",
      body: "It was cancelled {hours} hours before the start, so half the rental ({refund}) is refunded automatically and you keep {retained}. You can choose to approve the remaining {approvable} if you want to.",
    },
    fr: {
      title: "Annulée : « {itemTitle} »",
      body:
        "L'annulation a eu lieu {hours} heures avant le début : la moitié de la location ({refund}) " +
        "est remboursée automatiquement et tu conserves {retained}. Tu peux choisir " +
        "d'approuver le reste, soit {approvable}.",
    },
  },

  cancellation_settlement_none: {
    en: {
      title: "Cancelled: {itemTitle}",
      body: "It was cancelled less than 24 hours before the start, so no refund is due and you keep {retained}.",
    },
    fr: {
      title: "Annulée : « {itemTitle} »",
      body:
        "L'annulation a eu lieu moins de 24 heures avant le début : aucun remboursement n'est dû " +
        "et tu conserves {retained}.",
    },
  },
} as const satisfies Record<string, MessageSet>;

export type NotificationMessageKey = keyof typeof NOTIFICATION_MESSAGES;

/** Every key, for the suite that checks both languages are present and none has drifted. */
export const NOTIFICATION_MESSAGE_KEYS = Object.keys(
  NOTIFICATION_MESSAGES
) as NotificationMessageKey[];

/**
 * Renders one notification.
 *
 * Falls back to English for an unknown key rather than throwing — see the "nothing here may throw"
 * rule in `./index`. An unknown key cannot happen through the typed call sites, but
 * `notification.triggers` is also reachable from a scheduler job, where a thrown error would be
 * swallowed by `.catch(() => {})` and the notification lost without a trace.
 */
export const renderNotification = (
  key: NotificationMessageKey,
  lang: Language,
  params: Record<string, string | number> = {}
): Message => {
  const set = NOTIFICATION_MESSAGES[key] as MessageSet | undefined;
  const message = set?.[lang] ?? set?.en;
  if (!message) return { title: "Atussa", body: "" };
  return {
    title: interpolate(message.title, params),
    body: interpolate(message.body, params),
  };
};
