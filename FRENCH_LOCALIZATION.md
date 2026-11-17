# French (fr-CA) — what is done, what the app owes, and what the client still owes

Written against *Atussa French UI Translations — Developer EN Final* (received 17 November 2026,
20 pages, 394 string pairs). Audited against the backend and against `zip_rental` on the same day.

| | |
|---|---|
| Strings in the client's document | **394 pairs, 309 distinct English keys** |
| Of those, backend-generated | **4** (two notification titles, two notification bodies) |
| App-side infrastructure before this | **none** — `flutter_localizations` was declared and unused |
| Backend infrastructure before this | **none** — `User.language` was stored and never read |

**The short version.** Their document is almost entirely an *app* deliverable, and the app had no
localization at all: no `.arb` files, no `AppLocalizations`, no `l10n.yaml`, and 715 `Text()`
widgets holding English literals. So the work splits three ways — the backend text is done and
tested, the app has a generated string catalogue to wire up, and the client has to supply the
strings their document does not cover.

---

## 1. What the backend now does

### 1a. Notifications arrive in the recipient's language

`src/i18n/` is new. Every notification this server writes lives in one catalogue
(`src/i18n/notifications.ts`) in both languages, and the language is resolved **inside**
`notificationService.send()` from the recipient's `User.language`.

That last point is the whole design. A French renter is told their booking was accepted in French
even though the owner who accepted it reads English, and a scheduler job — which has no request and
no header to read — gets the same answer as an HTTP call.

**Nothing changed in the API shape.** `notification.title` and `notification.body` are still
rendered strings; they are simply rendered in the right language. Three keys are *added* to
`notification.data`:

| Key | Example | What it is for |
|---|---|---|
| `i18nKey` | `booking_request` | the catalogue entry that produced this row |
| `i18nLang` | `fr` | the language it was rendered in |
| `i18nParams` | `{"renterName":"Alex","itemTitle":"Scie"}` | the values, already formatted |

The app can ignore all three and keep displaying `title`/`body` — that is the supported path, and it
is what a push notification uses, because the operating system draws a push itself and there is no
client code between us and the lock screen. The keys exist so that a user who switches language can
have their **existing** notification list re-rendered, which `title`/`body` alone can never do.

### 1b. Money and dates follow section 27

`200,00 $` and `8 octobre 2026` in French; `$200.00` and `October 8, 2026` in English. Both come
from `Intl` with Node's full ICU, so there is no month table and **no new npm dependency** (which
could not ship through the crane-append deploy anyway).

One trap worth knowing before writing an assertion: the space before the `$` is a **no-break space**
(U+00A0), not the space on your keyboard. `"200,00 $" === formatMoney(20000, "fr")` is false for a
reason that is invisible on screen.

### 1c. Amounts stay in cents until the reader is known

`cancellation.service.ts` and `refund-request.service.ts` each had a local
`dollars()` writing `$12.34`, and built English sentences that were handed to the notification
layer fully formed. Those are gone. `settlementMessage()` now returns a catalogue key and integer
cents; the sentence is assembled where the reader's language is known.

### 1d. French plural rules

French and English disagree about zero — the client's own section 11 spells it out:
`0 réservation`, `1 réservation`, `2 réservations`. `plural()` in `src/i18n` applies the right rule
per language, and the review notification uses it (`1 étoile` / `3 étoiles`).

### 1e. Two things that were quietly broken

**`GET /languages` advertised fifteen languages.** Arabic, Hindi, Urdu, Japanese, Russian and nine
more — none of which has a single translated string, while `User.language` is typed `"en" | "fr"`.
A settings screen built from that list offers a choice the server cannot honour. It now returns the
two that exist.

**`language` accepted any string at all.** `Joi.string()` at registration, at Google sign-in and on
profile update, so `language: "klingon"` landed on the user document unchallenged. It is validated
against the supported list now, and `fr-CA` is accepted and folded to `fr` because that is what a
phone actually sends. **The validator deliberately has no default on the profile-update path** — a
`default` there would have put `language: "en"` on every profile save that omitted the field, and
silently switched every French user back to English the next time they edited their phone number.

### 1f. Eco badges and the dashboard equivalence

`GET /eco/my-impact` returned `label: "Eco Starter"` and `equivalence: "12 km by car"` ready-made.
Both are now localized from the client's own section 13 wording (*Éco-débutant*, *Éco-engagé*,
*Héros de la planète*, *Légende de l'impact*, *12 km en voiture*), chosen by `Accept-Language` or
`?lang=`. The response shape is unchanged — `label` is still one string.

Their note on that section is worth keeping in view: badge names should be localized **unless** they
become officially approved programme names, at which point they become proper nouns and stop being
translated.

### 1g. Verified

`scripts/i18n-run.cjs` — 35 offline checks plus the end-to-end ones against the real database:
two users, one French and one English, sent the same notification and asserted to receive different
text. It also prints which French strings are the client's own and which are ours awaiting
approval, so that list cannot quietly become permanent.

---

## 2. What the app has, and what it has to do

### 2a. You have a generated string catalogue

| File | What it is |
|---|---|
| `lib/l10n/app_en.arb` | 393 keys, the English from the client's document, with descriptions naming the source section |
| `lib/l10n/app_fr.arb` | the same 393 keys in fr-CA |
| `l10n.yaml` | points `flutter gen-l10n` at them |
| `pubspec.yaml` | `generate: true` added under `flutter:` |

`flutter gen-l10n` has been run and succeeds — `lib/l10n/app_localizations*.dart` holds 390 getters
and 3 methods that take parameters.

### 2b. Keys are namespaced by screen, and that is not cosmetic

**Six English strings take two different French translations depending on where they appear.** A
flat English→French map silently picks one and is wrong half the time:

| English | French | Where |
|---|---|---|
| Active | **Active** | a listing (`editListing_active`) |
| Active | **En cours** | a booking (`bookings_active`, `status_active`) |
| Add Item | **Ajouter** | bottom navigation (`term_addItem_bottomNavigation`) |
| Add Item | **Publier l'annonce** | the final publish button (`term_addItem_finalPublishAction`) |
| Home Address | **Adresse principale** | the address book (`account_homeAddress`) |
| Home Address | **Adresse de livraison** | checkout (`checkout_homeAddress`) |
| Location | **Lieu** | a listing (`listingDetails_location`) |
| Location | **Emplacement** | search filters (`filters_location`) |
| Boost add | **Mise en vedette de l'annonce** / **Mise en vedette** | two places in the boost flow |

### 2c. Three keys take parameters

```dart
AppLocalizations.of(context).listingDetails_messagePerson(name)
AppLocalizations.of(context).notifications_nameCancelledBookingItem(name, item)
AppLocalizations.of(context).notifications_nameHasRequestedRentItem(name, item)
```

The client wrote these with French placeholder names (`[Nom]`, `[objet]`); they were renamed to the
English ones, because ARB requires the same placeholder names in every locale and `gen-l10n`
otherwise prints the literal text `{nom}` on screen.

### 2d. What is left for you

1. **Wire `MaterialApp`** — `localizationsDelegates: AppLocalizations.localizationsDelegates`,
   `supportedLocales: AppLocalizations.supportedLocales`, and a `locale` driven by the user's choice.
2. **Replace the literals.** 715 `Text()` widgets, roughly 313 distinct user-facing strings. The
   catalogue covers what appeared in the two demonstration videos; anything it does not cover is a
   string to send back to the client (section 4 below).
3. **Persist the choice.** Section 27: *"Persist language selection across sessions."* Send it to
   `PUT /users/profile` as `language: "fr"` — it is validated now, and anything other than `en`/`fr`
   is a 400 rather than a silently stored value. Also send `Accept-Language: fr-CA` on requests, for
   the handful of endpoints that return a ready-made label.
4. **Do not translate user-generated content** — listing titles and descriptions, messages, names,
   addresses. The client is explicit, and the fixed list is not for them.
5. **Formatting**: `200,00 $`, `8 octobre 2026`, `2,5 km`, `TPS (5 %)` / `TVQ (9,975 %)` — note the
   space before `%` in French. `intl` is already a dependency; use `NumberFormat.currency(locale:
   'fr_CA')` rather than string concatenation.
6. **Check the notification list screen.** It reads `title`/`body`, which now arrive translated.
   Nothing to change unless you want to re-render stored rows on a language switch, which is what
   `data.i18nKey` and `data.i18nParams` are there for.
7. **Section 24 is a content problem, not a translation one.** Their note: the Help & Support screen
   holds unrelated credit FAQs and the Privacy Policy screen shows content for a different app
   (**ZIP**). *"Do not translate, retain, or publish those materials."* Confirmed in the source —
   strings like `"Add to Dispute Letter"` and `"Access or request a copy of your data."` are still
   in `lib`. They have to be removed, not translated.

---

## 3. The three booking statuses with no French

Their section 19 gives six status labels. The backend has **nine** booking statuses, and the three
added in November 2026 are not in their document:

| Status | English | French |
|---|---|---|
| `ready_for_handover` | Ready for handover | **not supplied** |
| `awaiting_return` | Return due | **not supplied** |
| `returned_awaiting_inspection` | Returned — awaiting inspection | **not supplied** |

All three are reachable today (`advance-booking-states` writes the first two automatically). Until
the client supplies French, a French user sees an English status on a screen that is otherwise
French. This is on the list in section 4.

---

## 4. What the client still owes — send this back to them

Their own final checklist says *"Send any missing source strings/screens to Atussa for French
localization."* This is that list.

1. **The 23 notification strings we wrote ourselves.** Their section 21 supplies four strings and
   then asks us to *"prepare notification strings for approvals, declines, rental start/end, return
   reminders, claims, and refunds"*. We have written all of them in fr-CA to their approved
   vocabulary; they are live and they need sign-off, not drafting. `scripts/i18n-run.cjs` prints the
   exact list.
2. **The three booking statuses in section 3 above.**
3. **The whole refund and claims vocabulary.** Their document has no *remboursement* strings at all,
   because those screens do not exist in the app yet and so were not in the videos: refund
   requested / approved / partially approved / declined, the owner's decision screen, the
   cancellation settlement wording, and the three-strike warnings.
4. **131 catalogue names.** 12 categories, 88 subcategories, 31 item types — `nameFr` is `null` on
   every one. Their document translates two words that appear on screen (*Électronique*, *Cuisine*)
   and neither matches our category names (*Electronics & Technology*, *Home & Kitchen*). This is
   the "100 catalogue entries" item from the questions sheet, and it is the single largest piece of
   French still outstanding.
5. **A decision on Spanish and Portuguese.** Their section 23 shows a four-language picker —
   English, Français, Español, Portuguese. Only French was supplied. `GET /languages` now returns
   English and French only; if the other two are real, they are two more full translations.
6. **The five legal documents in French**, as promised in their section 24 note. Still outstanding,
   and still marked "Draft for review before publication" in English.
7. **Atussa's own Help & Support and Privacy Policy content**, to replace the ZIP material.

### One thing in their document answers an open question

Section 16 carries this developer note:

> *"When rental charges are refunded under the approved policy, the corresponding Atussa service
> fees are also refundable."*

That is question 8 on the questions sheet — whether the renter's 15% comes back on a cancellation
more than 48 hours ahead. It says the fees **are** refundable, which matches the developer
specification and matches what the code does today, and contradicts the Terms of Use section 13 and
the Claims Policy section 12, which both say *"normally non-refundable"*. **It is still worth
getting in writing against the Terms**, because a note in a translation document is not where that
decision should live — but it is evidence, and it points the same way as the current behaviour.

Also confirmed in passing: the Terms link is `https://atussapp.com/conditions`, the acceptance
checkbox starts unchecked, and the claim windows are 24 hours for the owner to file and 24 hours for
the renter to respond.
