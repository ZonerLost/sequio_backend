# French (fr-CA) — what is done, what the app owes, and what the client still owes

Written against *Atussa French UI Translations — Developer EN Final* (received 17 November 2026,
20 pages, 394 string pairs). Audited against the backend and against `zip_rental` on the same day.

**A second delivery arrived the same day:** `Atussa_Developer_Translation_EN_FR.xlsx` and
`..._v2.xlsx`. **Use v2** — it is revised 2026-11-12, v1 is superseded, and v2 carries four rules
v1 does not. The workbook is the *catalogue*: the 131 taxonomy names that were the largest piece of
French outstanding. Section 6 below covers it, including the one place it contradicts the PDF.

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
4. ~~**131 catalogue names.**~~ **Supplied** — see section 6. 120 of 131 now have French; the
   11 that do not are listed there and are mostly the restricted item types.
5. **A decision on Spanish and Portuguese.** Their section 23 shows a four-language picker —
   English, Français, Español, Portuguese. Only French was supplied. `GET /languages` now returns
   English and French only; if the other two are real, they are two more full translations.
6. **The five legal documents in French**, as promised in their section 24 note. Still outstanding,
   and still marked "Draft for review before publication" in English.
7. **Atussa's own Help & Support and Privacy Policy content**, to replace the ZIP material.

---

## 6. The catalogue workbook (`..._EN_FR_v2.xlsx`, revised 2026-11-12)

**Use v2 and discard v1.** They differ in four sheets, and v2's Read Me adds four rules that v1 has
no equivalent of. v1 also says "67 item labels" where v2 says 68, and its UI strings use *vous*
where v2 uses *tu* — which is the conflict in 6c.

### 6a. What it filled in

| Sheet | Rows | Matched our slugs |
|---|---|---|
| Categories | 12 | **11 of 12** |
| Subcategories | 88 | **88 of 88** |
| Item Examples | 68 | 20 of our 31 (and 46 types we do not carry) |
| Search Aliases | 275 | see 6d |
| UI Strings | 42 | added to the ARB files as `cat_*` keys |

`scripts/seed-catalog.cjs` carries a `NAME_FR` lookup and **it has been applied to production on
2026-11-17**: 12 of 12 categories, 88 of 88 subcategories and 20 of 31 item types now return a
French display name, verified through `GET /items/catalog`. Nothing was overwritten — all 131 nodes
held `null` beforehand, checked first. The lookup is keyed by the same stable slugs the seed already
used, which is the single thing that made this a lookup instead of a migration, and re-running the
seed stays idempotent.

**The one id that does not match:** their category is `camping_outdoor`, ours has always been
`camping_outdoor_recreation`, and live listings reference ours. Their French is mapped on to our
slug. Never rename a slug to match a translation file — that is rule 1 of the catalogue.

**The 11 nodes still null**, and why that is deliberate: `weapon`, `motor_vehicle`, `child_car_seat`,
`mobility_aid`, `trailer`, `e_bike`, `drone`, `ladder`, `climbing_equipment`, `acoustic_guitar`,
`photo_booth`. Most are the restricted types, and their own Read Me says the file *"does not
authorize restricted rental items"*. Inventing French for those would read as an approval nobody
gave.

### 6b. 46 item types they describe that we do not carry

3D printers, bounce houses, arcade cabinets, air conditioners, augers, coolers and the like. They
are translated in the workbook and left out of the seed rather than kept as dead keys. If the
catalogue ever grows into them the French is already written — the workbook is the place to look.

### 6c. The conflict: *tu* or *vous*

**Their two documents address the user differently, and the same English string is translated both
ways.**

| | |
|---|---|
| The PDF, *"What are you looking for?"* | **"Que recherchez-vous?"** |
| The workbook, `search.placeholder` | **"Qu'est-ce que tu cherches?"** |

The workbook's Read Me is explicit: *"Use informal « tu » throughout the French app (brand voice:
« As-tu ça? »)"*. The PDF contains **no `tu` at all** — 20 of its 393 strings address the reader,
and every one uses *vous*.

**Nothing has been changed over this.** All 393 PDF strings, and the 23 backend notification strings
we wrote to match them, are in *vous*. The 42 workbook strings are in whatever the workbook says.
Rewriting 416 strings to *tu* on the strength of one Read Me line — when their own 20-page document
does the opposite — would be us choosing their brand voice for them.

**Our recommendation: go with *tu*, and have them confirm it in one line.** The Read Me is the more
recent document (2026-11-12) and it states the rule as a brand decision with an example, which is
the kind of thing a client decides and a developer does not. If they confirm, it is a mechanical
pass over the ARB files and `src/i18n/notifications.ts`, and it is far cheaper now than after the
app has 715 widgets wired to the English.

Two smaller points in the same Read Me, both already honoured by the PDF strings and by ours:

- *"French « objet » (not « article ») for rentable items."* The PDF already says *objet*
  throughout; v1 of the workbook said *article* and v2 corrected it.
- *"Québec typography: no space before ? ! ; :"*. Honoured everywhere except the client's own
  `Ex. :` prefixes, which appear six times in their PDF and keep a space before the colon. Left as
  they wrote them.

### 6d. The 275 search aliases are **not** imported, deliberately

137 of them are French, which is genuinely valuable — French search barely works without them, and
the seeded table has only 47 rows. But an alias is not a display name: it decides what the
classifier believes a listing is, and `CLAUDE.md` is blunt about the failure mode being *confidently
wrong*.

- 65 of their rows point at an item type we carry and are not already in our table. The rest point
  at the 46 types we do not have.
- Their types are `Synonym / variant`, `Brand / contextual`, `Usage / contextual` and
  `Faute courante`, which map to our `synonym` / `brand` / `usage` / `typo` weights. A brand filed
  as a synonym is the shortest path to a confident wrong answer, and their own Read Me says
  *"Brands, ambiguous terms, and contextual words require separate handling."*
- Their sheet also carries a per-row note: *"Review ambiguity before approval."*

So they go in through the admin dictionary (`PUT /admin/catalog/aliases`), reviewed, rather than as
a bulk seed. That is what the dictionary is for, and it takes effect without an app release.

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
