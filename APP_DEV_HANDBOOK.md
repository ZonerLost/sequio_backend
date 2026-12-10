# Atussa — app developer handbook

**Everything the app needs, in one file.** Generated from the seven working documents in the backend
repository on 10 December 2026, so nothing here was retyped.

All backend work is finished and live on both origins.

| | |
|---|---|
| Endpoints available to the app | **129** (plus 42 admin-only, not yours) |
| The app already calls | **96** |
| **Not wired up yet** | **33** — Part 1 lists them in priority order |
| Swagger | `GET /api-docs.json` — all 187 routes documented |
| Postman | `postman/Atussa-API.postman_collection.json`, generated from that same spec |
| REST host | `https://au2p3vkiqi.us-east-1.awsapprunner.com/api/v1` |
| Socket host | `wss://d2gl4lhyqlw2e6.cloudfront.net` — **different host, see Part 3** |

The 33 were measured by diffing the live spec against `zip_rental/lib`, not estimated.

**If you read only one part, read Part 1.** Parts 2–7 are the detail behind it, and Part 2 §1–§4 is
the part that breaks today.

---

## Contents

| | Part | What is in it |
|---|---|---|
| **1** | [The working list — what to do, in order](#part-1-the-working-list-what-to-do-in-order) | Every change that needs app work, ordered by what hurts most if it waits. Start here. |
| **2** | [The full change register](#part-2-the-full-change-register) | The reasoning behind each change, section by section, built up since November. Part 1 tells you what to do; this tells you why, and gives every field and error code. |
| **3** | [Chat and realtime](#part-3-chat-and-realtime) | The socket contract: connecting, every event in both directions, and the five things that will bite you. |
| **4** | [The rental catalogue and the Add Item picker](#part-4-the-rental-catalogue-and-the-add-item-picker) | The category tree, the free-text classifier, and the one 422 you have to handle. |
| **5** | [Location, distance and nearby search](#part-5-location-distance-and-nearby-search) | Coordinates, radius units, `sortBy=distance`, and why most listings had no point. |
| **6** | [Condition photos and signed URLs](#part-6-condition-photos-and-signed-urls) | Why booking photos are private, and the one rule about never storing a signed URL. |
| **7** | [French](#part-7-french) | What the backend translates, what the app still owns, and the "tu" conversion. |

---

# Part 1 — The working list — what to do, in order

*Every change that needs app work, ordered by what hurts most if it waits. Start here.*

*(Source: Part 1)*

All backend work is finished and live on both origins.

| | |
|---|---|
| Endpoints the app can use | **129** (plus 42 admin-only, not yours) |
| **The app already calls** | **96** |
| **Not wired up yet** | **33** — listed in Section A |
| Swagger | `GET /api-docs.json` — all 187 routes documented |
| Postman | `postman/Atussa-API.postman_collection.json`, generated from that same spec |

The 33 were found by diffing the live spec against `zip_rental/lib`, so they are what the app really
has not called — not a guess. Deeper reasoning for each change is in
**Part 2** (§1–§21); this file is the complete working list.

---

## Section A — the 33 endpoints to wire up

Ordered by what hurts most if it stays unwired.

### A1. Breaks a live flow — do these first

#### Handover and return (4)

**Nothing in the app reaches `active` today**, because only the handover endpoint writes it. Every
deadline in the system — the claim window, the deposit release, the owner's payout — is measured from
`handover.at` and `returned.at`, **not** from `startDate`/`endDate`. Until the app records them, all
of it runs off the agreed dates instead of what happened.

| | |
|---|---|
| `PUT /bookings/{id}/handover` | `{ at?, note? }` — **either party** may confirm |
| `PUT /bookings/{id}/return` | `{ at?, note? }` — either party |
| `PUT /bookings/{id}/return/dispute` | the party who did *not* record it may contest, once |
| `GET /bookings/{id}/cancellation-quote` | what cancelling right now refunds |

- **Either party, deliberately.** Whoever has their phone out at the kerb does it; requiring the
  owner means a renter standing there with the drill cannot start the clock.
- **`at` may be backdated up to 7 days.** The confirmation usually happens after the event.
- Confirming a handover on an **unpaid** booking warns rather than refuses.
- **Show the cancellation quote before the cancel button.** It is the same function the cancellation
  itself uses, so a quote shown and a refund computed elsewhere cannot disagree. Either party may
  read it.

#### Condition photos (2)

| | |
|---|---|
| `POST /bookings/{id}/pre-photos` | multipart, field `photos`, max 5 |
| `POST /bookings/{id}/post-photos` | multipart, field `photos`, max 5 |

These are the evidence that settles who pays for a scratch. **The URLs come back signed and expire
in 1 hour** — read `photoUrlsExpireAt` and re-fetch the booking rather than caching the URL. Do not
store a signed URL anywhere.

#### Refund requests (5)

An early return **refunds nothing by itself** — the client was explicit. Recording the return starts
the inspection clock; this is the only thing that moves money.

| | |
|---|---|
| `POST /bookings/{id}/refund-request` | `{ amountCents, reason }` renter asks |
| `GET /bookings/refund-requests` | both sides, tagged `myRole` |
| `GET /bookings/{id}/refund-requests` | on one booking |
| `PUT /bookings/refund-requests/{requestId}/decide` | `{ approve, amountCents?, note }` owner |
| `PUT /bookings/refund-requests/{requestId}/withdraw` | renter |

- **A decline is final** — there is no escalation path, by design. Do not tell the renter it will be
  reviewed.
- **The cap excludes the Atussa fee** and asking above it is refused *with the cap named*. Show that
  message; don't silently clamp the input.
- A 24–48h cancellation opens one of these automatically, pre-filled — the owner only has to decide.

#### Owner cancellation (1)

| | |
|---|---|
| `PUT /bookings/{id}/owner-cancel` | multipart: `reason`, `explanation`, `evidence` files |

Owners had **no way to cancel at all** before this. Allowed only from `accepted` or
`ready_for_handover`. `explanation` is required in every case, not just "other" — a bare category is
not something an administrator can review weeks later.

**First cancellation is a warning, second within 90 days a final warning, third a suspension.** Show
the owner where they stand before they confirm.

### A2. Section 4 claims — new, three screens

| | |
|---|---|
| `POST /disputes/claims/open/{bookingId}` | `{ stage, reason, description, amountClaimedCents? }` |
| `GET /disputes/claims` | both sides, tagged `myRole` + `responseOverdue` |
| `PUT /disputes/claims/{id}/respond` | `{ text }` — one reply only |

A claim **is** a dispute: it appears in `GET /disputes/my`, takes evidence through the existing
`POST /disputes/{id}/evidence`, and renders in whatever dispute UI you already have.

**Drive the reason picker off `stage`** — a mismatch is a 400 naming the valid ones:

| `stage` | who | reasons | window |
|---|---|---|---|
| `at_pickup` | renter | `not_handed_over`, `item_not_as_described` | 24h after handover |
| `during_rental` | renter | `stopped_working`, `item_not_as_described` | handover recorded, not yet returned |
| `after_return` | owner | `item_damaged`, `item_not_returned`, `late_return` | 24h after `returned.at` |

- **`suggestedRemedy` is what they are asking for, never what they are getting.** Nothing is
  refunded on a claim alone — an administrator rules. Label it as the ask. Hide it entirely when
  `apportionable` is `false` (the figure is 0 and meaningless).
- **`amountClaimedCents` is required for `after_return`**, in cents, capped by the deposit held. You
  can cap the input client-side from `deposit.amountCents` on the booking.
- **A 409 means "already claimed at this stage"** — it does *not* mean they cannot claim at another.
  Don't disable the button on the strength of one existing claim.
- `respondBy` is 48 hours. A late answer is still accepted and flagged `respondedLate`.

### A3. Extensions — new, one screen each side

| | |
|---|---|
| `POST /bookings/{id}/extension` | `{ requestedEndDate, message? }` renter, while live |
| `GET /bookings/extensions` | both sides, tagged `myRole` |
| `PUT /bookings/extensions/{requestId}/decide` | `{ approve, note }` owner — **note required to decline** |
| `PUT /bookings/extensions/{requestId}/withdraw` | renter, while pending |

**Two different figures, show the right one to each side:**

- **`extraCostCents`** — what the renter pays → the renter
- **`ownerEarningsCents`** — what the owner gets → the owner, on the Accept screen

Showing an owner the renter's total invites them to think that is their share.

- **Days are calendar days.** Asking for two more adds two. If you preview this client-side, do not
  divide milliseconds and ceil — that reads as three, and it is the bug this had before launch.
- **409** = somebody else has those dates, or a request is already pending. Both are normal.
- **Approving moves `endDate` and `totalDays` and nothing else.** `pricing` is deliberately
  unchanged, so **do not recompute a booking total from `pricing` after an extension** — the extra
  cost lives on the request.

### A4. Item not returned — new, one button

| | |
|---|---|
| `POST /bookings/{id}/not-returned` | `{ description? }` — **owner only**, from 1h overdue |

Returns `{ disputeId, escalatesAt, hoursLate }`. It opens a Dispute, so the existing disputes UI
shows it. It blocks nobody and charges nothing: **24 hours later** the renter is blocked from renting
and the deposit is settled automatically.

### A5. Legal documents — 5 endpoints, and they gate everything later

| | |
|---|---|
| `GET /legal` | the current version of each document |
| `GET /legal/{slug}` | read one |
| `GET /legal/pending` | what this member still has to accept |
| `POST /legal/accept` | `{ slug }` — records who accepted what |
| `GET /legal/my-acceptances` | their own history |

- **The client cannot name the version it accepts** — it is resolved server-side from what is
  published. A client that could name its own could record an acceptance of something the person
  never saw.
- **French is served first** here, the reverse of the rest of the API. The response says which
  translation was actually served, because the acceptance records what was read.
- **`GET /legal/pending` prompts at every setting, including while enforcement is off.** That is how
  everyone moves onto a new version without an outage — you can build and test the whole flow before
  anything is refused.
- The checkbox exists in your checkout screen today but **nothing was ever recorded**. `POST
  /bookings` now records it.

> **Nothing is published yet** (0 documents). The client has to supply the text. Build against
> `GET /legal` returning an empty list and handle that gracefully.

### A6. Identity verification — 2 endpoints

| | |
|---|---|
| `GET /users/identity` | `{ status, verifiedAt, lastError, required }` |
| `POST /users/identity/session` | `{ sessionId, url, status }` — open `url` in a webview |

- **No document ever reaches our database.** Stripe collects the photo and selfie and keeps the file.
  Never send us a document, a name read off one, or a date of birth extracted from one.
- **The webhook completes the check, not the return URL.** Stripe sends the member back *before* the
  comparison finishes, so a client that treats the redirect as success shows a verified badge to
  somebody who has not passed. Poll `GET /users/identity`.
- **A second tap reuses the open session** — each new session is a real charge (~$2), so don't call
  `session` on every screen open.
- Currently switched off; `required` tells you when it starts applying.

### A7. The catalogue — 2 endpoints the Add Item screen needs

| | |
|---|---|
| `GET /items/catalog` | 12 categories, 88 subcategories, 31 item types, with French names |
| `GET /items/classify?title=…` | suggests a category from a free-text title |

- **Never use a translated label as an identifier** — everything references a `slug`.
- `classify` returns `ambiguous: true` when the top two candidates are close. **Show the choices
  instead of pre-selecting one** — a brand alone (e.g. "Kärcher") can mean three different item
  types and must never auto-select.
- A declared `prohibited` or `under_review` item type is refused with **422** and a policy note.

### A8. Saved cards — 1 endpoint, currently inert

| | |
|---|---|
| `POST /payments/setup-card` | `{ bookingId }` → a SetupIntent client secret |

For bookings **more than 7 days out**: save the card, charge 48h before the rental. The backend is
ready and **stays switched off until the app can confirm a SetupIntent** — this endpoint is the only
thing blocking it.

> **Correction worth noting:** `POST /payments/methods` rows are *labels*, not chargeable cards. If
> you have been treating them as saved cards, they aren't. Only a SetupIntent produces something
> chargeable.

### A9. Report buttons — 3 endpoints

| | |
|---|---|
| `POST /items/{id}/report` | `{ reason, description? }` |
| `POST /reviews/{id}/report` | `{ reason, description? }` |
| `POST /chats/{id}/messages/{msgId}/report` | `{ reason, description? }` |

The client asked for these explicitly as a backstop to the text filter: *"people will find ways
around the filter"*. One report per reporter per target (409 on a second), but two different messages
from the same person are two reports.

---

## Section B — changes with no new endpoint, that break the app today

These need no new call. They break what you already have.

### B1. `paymentStatus` — four values mean "paid"

```dart
// wrong
bool get isPaid => paymentStatus == "paid";

// right — all four mean the renter has paid
bool get isPaid => const [
  "paid",
  "payout_pending",     // rental ended, owner's transfer queued
  "payout_initiated",   // transfer in flight
  "paid_out",           // owner has been paid
].contains(paymentStatus);

// separately: a partial refund still means they paid
bool get hasPaid => isPaid || paymentStatus == "partially_refunded";
```

`payout_pending` and `payout_initiated` are the easy ones to miss — they appear in the minutes
between a rental ending and the transfer going out, which is exactly when a renter opens the booking.
Until this is fixed the app offers **Pay Now on a rental that is already settled**.

Full list: `unpaid`, `paid`, `failed`, `payout_pending`, `payout_initiated`, `paid_out`,
`partially_refunded`, `refunded`.

### B2. The renter sees one number, not a breakdown

Read **`showRenterBreakdown`** from `GET /payments/config`. Do not hardcode it. Under the live
pricing model it is `false`: the renter sees one total plus the tax line — no base price, no markup,
no commission, no itemised fee, and `atussaFeeExplainer` comes back empty.

The full breakdown stays in the response and stays visible to **owners**. Only the renter-facing
view changes.

### B3. Bookings can now cancel themselves — twice over

Two paths end a booking with nobody pressing anything:

- a **failed card capture** → `status: cancelled`, `paymentStatus: failed`
- an **owner suspension** → every future booking of theirs, refunded in full

If your UI assumes a cancellation was somebody's decision, that assumption is now wrong. Read
**`cancelReason`** — it is prefixed `[payment failed]` or `[owner suspended]`.

### B4. A renter can be blocked from renting — handle the 403

`POST /bookings` returns **403** with a message naming the reason when the renter has an unreturned
item. **Show that message**, not a generic error — it is what prompts them to return the item.

This is **not** a ban. `isBanned` is unchanged and still means a closed account.

### B5. The Add Item screen needs a deposit field

Only **3 of 37** listings have one. `ownerSetAmount: false` means *the owner was never asked* — it
does **not** mean "no deposit". Treat it as a prompt.

### B6. `holdWindowWarning` goes beside Accept, on a pending booking

The client's rule is to warn the owner **before** he accepts a rental too long for a single deposit
hold to cover. It is `null` once accepted, so a UI that shows it on any booking state shows nothing
where it matters.

### B7. French is "tu", not "vous" — all 393 strings

Not a find-and-replace:

- `votre` → `ton` / `ta` / `tes` **by the gender of the noun**: `ton objet`, **`ta` réservation**,
  `tes` annonces. A bulk replace writes "ton demande", wrong in a way an English reader cannot see.
- The `-ez` imperatives carry no "vous" to search for: `Prenez`→`Prends`, `Laissez`→`Laisse`,
  `Communiquez`→`Communique`.

The backend's own notification strings are already converted.

### B8. Sort order changed

`GET /items` now defaults to `sortBy=relevance`, not `createdAt`. A boosted listing is a **lift
inside the score**, not the top of every page, and carries `featured: true` so you render the label
yourself. `sortBy=distance` is the one order that does not favour boosts.

---

## Section C — new fields on responses you already read

### On every booking

```jsonc
{
  "status": "active",              // 9 values, all now reachable
  "paymentStatus": "paid_out",     // see B1
  "bookingType": "instant",        // instant bookings auto-confirm now

  "handover": { "at": "...", "by": "<userId>", "note": "..." },
  "returned":  { "at": "...", "by": "<userId>", "note": "..." },

  "deposit": {                     // computed on read
    "amountCents": 20000,
    "ownerSetAmount": true,        // false = never asked, NOT "none"
    "holdUntil": "...",            // rental end + 3 days
    "holdWindowWarning": "...",    // or null — show beside Accept only
    "exceedsHoldWindow": false
  },
  "depositHold": {                 // live state, absent if none
    "status": "authorized",        // pending | authorized | released | captured | failed
    "amountCents": 20000,
    "capturedCents": 7500
  },

  "notReturned": { "reportedAt": "...", "escalatesAt": "...", "escalated": false },
  "extendedAt": "...",             // set when an extension was approved
  "cancelReason": "[payment failed] ...",
  "settlement": { "ownerRetainedCents": 4250 },
  "photoUrlsExpireAt": "..."       // re-fetch rather than caching photo URLs
}
```

`item.location` on a booking is **masked until the booking is `accepted`** — `address` dropped,
point rounded to ~1.1 km, `approximate: true` and `approximateRadiusM` set so you draw a circle
rather than a pin. `pending` is not enough; a request is not a confirmation.

### On a dispute / claim

```jsonc
{
  "claimStage": "after_return",   // or ABSENT = an ordinary dispute, not a claim
  "amountClaimedCents": 7500,
  "respondBy": "...",             // 48h
  "response": { "text": "...", "at": "...", "by": "<userId>" },
  "outcome": {
    "refundCents": 0,
    "depositCapturedCents": 7500,
    "inFavourOf": "owner",        // renter | owner | split
    "note": "..."
  },
  "myRole": "reporter",           // reporter | reported_against
  "evidenceUrlsExpireAt": "..."   // signed, 1 hour
}
```

**Absent `claimStage` means an ordinary dispute.** Do not default it to a stage.

### On an item

`taxonomy: { category, subcategory, itemType, source }` (all nullable), `usageNotes`,
`depositAmount`, `isPaused`, `featured`, `distanceKm`, and the masked-location fields above.

`quantity` is capped at 1 — sending 3 gets a 400 explaining why.

### On the user profile

`GET /users/profile` carries `compliance.age` and `compliance.residency`, each with
`needsDateOfBirth` / `needsProvince` (= *ask*) and `blocked` (= *refuse*). **Both prompt at every
setting, including while enforcement is off**, which is how you build the flow before anything is
refused. Also `rentingBlockedSince` and `language`.

---

## Section D — the compliance rules, and why they are off

18+, terms acceptance, Quebec-only and the ID check are **all decided and all switched off**. They
stay off until the app can collect the data, because turning them on now locks everybody out:

| | |
|---|---|
| members with a date of birth | **0 of 57** |
| province normalising to `QC` | **1 of 57** |
| identity verified | **0** |
| legal documents published | **0** — the client's gap, not yours |

*Checked against production 10 December 2026. It was 39 members on 9 December — the platform is
growing, but these numbers have not moved.*

**The order is fixed and it is not ours:** you ship the collection screens → the client publishes the
legal documents → *then* the switches flip. Flipping first is a platform-wide outage.

What's needed: a **date of birth** field, a **province** field (the app currently sends `"Canada"` as
the province), a **terms checkbox**, and the **identity flow** (A6).

One rule is **not** behind the switch: a date of birth that is supplied and under 18 is refused at
every setting.

---

## Section E — things that will surprise you

**Sockets must use long-polling, on a different host.** App Runner refuses WebSocket upgrades and
always will. Use `d2gl4lhyqlw2e6.cloudfront.net` for sockets, which accepts them; REST stays on App
Runner. The same token works on both.

**There is no `notification` socket event.** Notifications arrive as `conversation_updated` with
`type: "notification"`. The app currently listens for `notification`, which is silent — that is a
client-side bug, not a missing feature.

**`new_message` carries `conversationId`** as well as the message's own `conversation` field. Read
`conversationId`.

**The text filter lifts once a booking is live.** Contact details and 7+ digit numbers are blocked in
listings and chat *before* a booking, and allowed after — the two parties have to meet. A **422** with
`errors.blockedBy` names the rules that fired, so you can show your own French copy rather than
parsing an English sentence. The matched fragment is deliberately never returned.

**Error envelope** is always `{ success, message, data?, errors? }`. Upload mistakes are **400** now
(wrong field name, oversized file, bad MIME), not 500.

---

## Checklist

**Breaks today**
- [ ] B1 — every `== "paid"` → the four-value list
- [ ] B2 — read `showRenterBreakdown` from the API
- [ ] B3 — stop assuming a cancellation was a decision; read `cancelReason`
- [ ] B4 — handle the 403 on `POST /bookings`, show the message

**Live flows that are unreachable without you**
- [ ] A1 — handover + return + return-dispute + cancellation-quote (4)
- [ ] A1 — pre/post condition photos (2)
- [ ] A1 — refund requests (5)
- [ ] A1 — owner cancellation (1)

**New features**
- [ ] A2 — claims (3)
- [ ] A3 — extensions (4)
- [ ] A4 — item not returned (1)
- [ ] A7 — catalogue + classify on Add Item (2)
- [ ] A9 — three report buttons (3)

**Unblocks a switched-off feature**
- [ ] A5 — legal documents (5)
- [ ] A6 — identity (2)
- [ ] A8 — SetupIntent (1)

**Fields and UI**
- [ ] B5 — deposit field on Add Item
- [ ] B6 — `holdWindowWarning` beside Accept, pending only
- [ ] B7 — "tu" across 393 strings
- [ ] B8 — expect the new default sort
- [ ] Section C — the new booking and claim fields
- [ ] Section D — date of birth, province, terms tick

Ask me about any of it — field shapes, error codes, or a walkthrough of a flow end to end.


---

# Part 2 — The full change register

*The reasoning behind each change, section by section, built up since November. Part 1 tells you what to do; this tells you why, and gives every field and error code.*

*(Source: Part 2)*

Written for the Flutter app (`zip_rental`). **Re-audited against the app's own source on
2026-11-17**, after your "app updates according to canva" and bundle-id commits, so everything below
is a **confirmed** gap today — not a list of everything the backend can do. Things the app already
handles (dispute `myRole`, `evidenceUrlsExpireAt`, chat image messages, `create-intent`, payout
onboarding, the `distance` filter) are deliberately left out.

**One item is now done and has been removed from the list:** the socket listener. `chat_controller`
reads `conversation_updated` with `type: "notification"` — that was §7's blocker and notifications
arrive live now.

> ## What changed on 2026-11-17, and why §2 is suddenly urgent
>
> The backend deployed four commits that had been sitting unshipped. Two of them run **scheduled
> jobs that write booking statuses on their own**, every ten minutes, with nobody tapping anything.
> `ready_for_handover` and `awaiting_return` are appearing in production **now**, and the app's
> `BookingStatuses.all` does not contain either. Whatever your status switch does with an unknown
> string, it is doing it today.
>
> The same deploy made notification `title` and `body` arrive **translated** into the recipient's
> language, and started sending `return_photo_reminder` to real renters.

| | |
|---|---|
| Base URL | `https://<api-host>/api/v1` |
| Auth | `Authorization: Bearer <accessToken>` on everything except `POST /bookings/quote` |
| Envelope | `{ success, message, data?, errors?, pagination? }` — unchanged |
| Swagger | `/api-docs` and `/api-docs.json` — 120 documented paths |

**Money units — the one thing that will bite you.** Every field ending in `Cents` is an integer
number of cents. The **only** dollar figures are `amount` in the refund-request bodies you *send*,
and `payment.refundedAmount`. Do not divide a `Cents` field twice, and do not send cents where
dollars are expected — `amount: 4000` is read as $4,000 and refused by the cap.

**Priority:**

| | Section | Why |
|---|---|---|
| **Now** | 14 | Deployed 7 Dec: search order changed, two new listing rules, ratings fixed |
| High | 15 | New prompts and screens for section 6 — nothing enforced yet, but collecting the data now is what lets the client switch the rules on |
| **Critical** | 16 | "tu" everywhere, and the four collection screens the client needs before rules they have already decided can be turned on |
| **Now** | 17 | Live since 9 Dec: `paid_out` is reachable and the renter sees one number instead of a breakdown |
| **Now** | 19 | Deposits and late returns are live: new booking fields, a deposit field on Add Item, the not-returned button, and a 403 a blocked renter can hit |
| **Now** | 20 | Extensions need a screen each side; inspection reminders need only a new notification type handled, and must not be read as completion |
| **Now** | 21 | Claims are live and they are Disputes: one new field, five routes, and a suggested remedy that must never be shown as a decision |
| **Now** | 13 | Three rules deployed 5 Dec; two of them change responses you already read |
| **Now** | 2 | Two unknown statuses are being written in production as of 17 Nov, automatically |
| **Now** | 1 | A live state the app mishandles today |
| **Now** | 12 | French: 393 strings are waiting in your repo and no screen reads them |
| High | 3, 4, 5 | Features with no app screens at all — owners and renters cannot reach them |
| Medium | 6, 7 | Owner cancellation, and five notification types |
| Low | 8, 9 | Built and switched off, or cosmetic |
| Later | 10, 11 | Needs coordination with a backend switch |

---

### 1. Required now: `isPaid` is wrong

`lib/models/bookings/booking_models.dart:601`

```dart
bool get isPaid => paymentStatus == BookingPaymentStatuses.paid;
```

`BookingPaymentStatuses` knows four values. The backend has **eight**:

```
unpaid · paid · failed · payout_pending · payout_initiated · paid_out · partially_refunded · refunded
         ▲                 ▲                  ▲                ▲            ▲
      known            missing            missing          missing      missing
```

**`partially_refunded` is reachable in production today.** A renter who cancels 24–48 hours before
the start gets half the rental back automatically, and the booking is left part-refunded. The app
already calls `PUT /bookings/:id/cancel`, so this path is live — and `isPaid` returns `false` for a
booking that has been paid, so the app offers Pay Now on it.

Invert the test. The not-paid set is closed at two and will stay that way:

```dart
class BookingPaymentStatuses {
  static const String unpaid = 'unpaid';
  static const String paid = 'paid';
  static const String failed = 'failed';
  static const String payoutPending = 'payout_pending';
  static const String payoutInitiated = 'payout_initiated';
  static const String paidOut = 'paid_out';
  static const String partiallyRefunded = 'partially_refunded';
  static const String refunded = 'refunded';

  /// The only states in which money has NOT been taken. Everything else means paid,
  /// including part-refunded and paid-out. A null status predates the field.
  static const Set<String> notPaid = <String>{unpaid, failed};
}

bool get isPaid => !BookingPaymentStatuses.notPaid.contains(paymentStatus ?? 'unpaid');
```

Doing it this way also covers `paid_out`, which arrives when the backend flips
`STRIPE_CHARGE_MODEL` (§10) — so this is a one-time fix, not one you repeat per release.

**What to show:**

| `paymentStatus` | Pay Now | Badge |
|---|---|---|
| `unpaid`, `failed`, null | yes | "Payment required" |
| `paid`, `payout_pending`, `payout_initiated`, `paid_out` | no | "Paid" |
| `partially_refunded` | no | "Partially refunded" — amount from `booking.settlement.refundedCents` |
| `refunded` | no | "Refunded" |

`refunded` already carries a comment in the app saying *"a live booking becomes payable again"*.
That is true for an admin refund and **not** for a cancellation refund — a cancelled booking is
over. Gate Pay Now on the booking status too, not on `paymentStatus` alone.

---

### 2. Booking statuses — the app knows six of nine

`BookingStatuses.all` at `lib/models/bookings/booking_models.dart` lists
`pending, accepted, active, completed, declined, cancelled`. The backend declares nine:

```
pending → accepted → ready_for_handover → active → awaiting_return → returned_awaiting_inspection → completed
                └──────────────► declined                                                 cancelled ◄── (any live state)
```

**Which of the three new ones actually occur — this matters, don't build for all of them equally:**

**All three now occur. Add all three.**

| Status | Written by | Suggested label |
|---|---|---|
| `ready_for_handover` | the backend, once the rental has begun and been paid for | "Ready for handover" |
| | *an **unpaid** booking stays `accepted` — it never reaches this state* | |
| `awaiting_return` | the backend, once the rental period has ended with the item still out | "Return due" |
| `returned_awaiting_inspection` | `PUT /bookings/:id/return` | "Returned — awaiting inspection" |

The first two are written by a scheduled job which has been **live in production since
2026-11-17, 10:46 UTC**, running every ten minutes. They appear **without anyone tapping
anything** — a booking you are showing as "Confirmed" becomes "Ready for handover" on its own when
the rental starts. Two consequences for the app:

- **A booking's status can change while the screen is open.** Refresh on resume, or the renter sees
  a stale label on the morning of their rental.
- **`ready_for_handover` is where the handover button belongs** (§4). It is the state that means
  "today is the day" — and it is also cancellable, which `accepted` and `active` are not both.

Make the status switch fall through to a readable default regardless, so a future state never
renders blank.

Two more things in the same file:

- **`active` is reachable now.** It is written by `PUT /bookings/:id/handover`. The app already knows
  the string but has no way to produce it, because it never calls that endpoint (§4).
- **Map `accepted` to "Confirmed" in the UI only.** The client's spec calls it Confirmed; the
  database will always say `accepted`. Never send or store "confirmed".

---

### 3. Cancellation — what the renter gets back

Measured from when the rental **starts**, in the **listing's** time zone.

| Cancelled | Renter gets back | Owner keeps |
|---|---|---|
| more than 48h before the start | everything — rental, delivery, service fee, taxes | nothing |
| 24–48h before the start | 50% of the rental, automatically. Service fee is not refundable | 85% of the retained half, and may approve the other 50% |
| less than 24h before the start | nothing | their whole share |

#### 3a. Show the conditions **before** booking — `POST /bookings/quote`

Public, already called by the app. The response gained one field:

```json
{
  "cancellationConditions": [
    "Cancel more than 48 hours before the rental starts and you are refunded in full, including fees and taxes.",
    "Cancel between 24 and 48 hours before the start and 50% of the rental is refunded automatically. The service fee is not refundable. The owner may choose to approve the rest.",
    "Cancel less than 24 hours before the start and no refund is due.",
    "Times are measured against the listing's local time zone."
  ]
}
```

**Render them verbatim, as a list.** They come from the server so the policy can change without an
app release — do not hardcode the hours or the percentage, and do not reword them.

#### 3b. Show the refund **before** cancelling — `GET /bookings/:id/cancellation-quote`

New. **Either party may call it** — the numbers that say what the renter gets back also say what the
owner keeps. It runs the *same function* the cancellation itself runs, so what you show and what gets
refunded cannot disagree.

```json
{
  "tier": "partial",
  "startsAt": "2026-11-14T14:00:00.000Z",
  "startsAtLocal": "Nov 14, 2026, 9:00 a.m.",
  "timeZone": "America/Toronto",
  "timeZoneSource": "coordinates",
  "clockSource": "pickup_time",
  "hoursUntilStart": 31.4,
  "currency": "CAD",
  "paidCents": 10459,
  "refundable": true,
  "apportionable": true,
  "refund":   { "rentalCents": 5000, "deliveryCents": 1000, "feeCents": 0, "taxCents": 0, "totalCents": 6000 },
  "retained": { "ownerCents": 4250, "platformCents": 209, "totalCents": 4459 },
  "ownerApprovableCents": 5000,
  "conditions": ["…same four strings…"]
}
```

**Render:** `tier`, `refund.totalCents`, `startsAtLocal`, and — in the `partial` tier only —
`ownerApprovableCents` as *"the owner may choose to refund a further $50.00"*. Phrase it as a
possibility, never a promise: the owner can decline, and there is no appeal (§5g).

`startsAtLocal` is pre-formatted (`en-CA`, medium date + short time) and carries **no zone
abbreviation** — put `timeZone` beside it. Do not format `startsAt` yourself; the device's zone is
not the listing's.

**Three flags that change the screen:**

- **`refundable: false`** — nothing to give back (unpaid booking). Show the conditions, no figure.
- **`apportionable: false`** — the stored breakdown does not reconcile. This is every booking made
  before 2026-09-29: they folded a $100 security deposit into the total. A **full** refund still
  works; a **50%** split is refused by the server. On `partial` + `apportionable: false`, show no
  amount — say support will confirm it.
- **`hoursUntilStart` goes negative** once the rental has started; `tier` will be `none`. Don't
  render it as a countdown.

#### 3c. `PUT /bookings/:id/cancel` — new response block, new legal state

Endpoint and body unchanged. The response now carries:

```json
"cancellation": {
  "tier": "partial",
  "refundCents": 6000,
  "refundOutstanding": false,
  "ownerApprovableCents": 5000,
  "timeZone": "America/Toronto",
  "hoursBeforeStart": 31.4
}
```

**`refundOutstanding: true` means cancelled but the money did not move** — Stripe refused and support
retries by hand. The cancellation stands. Say so honestly:

> Your booking is cancelled. The $60.00 refund didn't go through — our team is on it.

No success message, and no retry button; there is no endpoint for the renter to retry.

**`ready_for_handover` is now cancellable by the renter**, so if the Cancel button is gated on
status, add it. (That state does not occur yet — see §2 — but the guard is already live.)

After a cancellation the booking carries:

```json
"settlement": {
  "refundedCents": 6000,
  "refundBreakdown": { "rental": 5000, "delivery": 1000, "fee": 0, "tax": 0 },
  "ownerRetainedCents": 4250,
  "platformRetainedCents": 209
}
```

---

### 4. Handover and return — a whole lifecycle with no app screens

**The app calls none of these.** `handover.at` and `returned.at` are what every deadline in the
system is measured from — the inspection window, the deposit release, the owner's payout — and
neither can be recorded from the app today. This is the largest functional gap.

#### 4a. `PUT /bookings/:id/handover` — the item changed hands

```json
{ "at": "2026-11-14T14:05:00.000Z", "note": "Met at the back entrance" }
```

Both fields optional (`at` defaults to now, `note` max 500). Moves the booking to **`active`**.

- **Either party may confirm.** Whoever has their phone out at the kerb. Put the button on both the
  renter's and the owner's booking screen; who confirmed is recorded server-side.
- **Allowed from `accepted` or `ready_for_handover`.** Anything else answers 400 naming the status.
- **An unpaid booking warns rather than refuses** — the response still succeeds. Surface the warning;
  don't treat it as an error.

#### 4b. `PUT /bookings/:id/return` — the item came back

Same body. Moves the booking to **`returned_awaiting_inspection`** (the status from §2).
Allowed from `active` or `awaiting_return`. Either party again.

#### 4c. Backdating, on both

`at` may be **up to 7 days in the past** and never in the future. The confirmation usually happens
after the event — the handover is at the door, the tap is on the bus home.

| | Message |
|---|---|
| future | `The time cannot be in the future` |
| over 7 days ago | `The time cannot be more than 7 days ago — contact support to correct it` |

Give the user a date-time picker bounded to `[now − 7d, now]` rather than letting them hit the 400.

#### 4d. `PUT /bookings/:id/return/dispute` — contesting the time

```json
{ "claimedAt": "2026-11-16T18:00:00.000Z", "reason": "It was dropped off the evening before" }
```

`claimedAt` required, not in the future. `reason` required, 3–500 chars.

**This does not change the recorded time.** It stores the disagreement for an administrator and
notifies the other party. Only the party who did **not** record the time may contest, and only once.
Word the screen accordingly — "flag this time for review", not "correct this time".

#### 4e. An early return refunds nothing by itself

Recording a return starts the inspection clock. It moves no money. The only thing that does is a
refund request (§5) — build the two together or the return screen will read as if the renter is
owed something automatically.

---

### 5. Refund requests — two new screens

Two situations, one mechanism:

- **`early_return`** — the renter brought the item back early and asks for something back. The owner
  approves an amount or declines.
- **`cancellation_balance`** — the "other 50%" after a 24–48h cancellation. The backend opens this
  **automatically**, pre-filled. Your app does not create it; the owner just finds it waiting.

```
renter asks ──► pending ──► owner approves       ──► approved  (money moves)
                   │        owner approves less  ──► approved  (approvedCents < requestedCents)
                   ├──► owner declines ──► declined   (final — no appeal)
                   └──► renter withdraws ──► withdrawn (may ask again)
```

#### 5a. `POST /bookings/:id/refund-request` — the renter asks

```json
{ "amount": 40.00, "reason": "Returned the drill two days early, barely used it" }
```

`amount` in **dollars**. `reason` required, 10–1000 characters.

| | Status | Message |
|---|---|---|
| Caller is not the renter | 403 | `Only the renter can request a refund` |
| Return not confirmed yet | 400 | `Confirm the item has been returned first — an early-return refund is measured from the real return time` |
| Returned at or after `endDate` | 400 | `This rental ran to its end date, so there is no early return to refund` |
| Booking not paid | 400 | `This booking has not been paid for` |
| Over the cap | 400 | `The most you can ask for on this booking is $62.50` |
| One already pending | 409 | `There is already a refund request waiting on this booking` |

Two shape the UI:

- **Gate the button on `booking.returned.at` existing and being before `endDate`.** That is the first
  precondition and the one renters will hit — and it is why §4 has to ship first or this screen is
  permanently unreachable.
- **Show the cap message verbatim** and re-prompt with that figure. The server names the cap rather
  than silently clamping, deliberately: a renter who asks for $80 and quietly gets a $60 request
  reads the owner's partial approval as a second cut.

The cap excludes the renter-side service fee — Atussa's charge, not the owner's to give away.
Answers **201**.

#### 5b. `GET /bookings/refund-requests` — one list, both sides

```
GET /bookings/refund-requests?status=pending&role=owner&page=1&limit=20
```

`status` = `pending|approved|declined|withdrawn`, `role` = `renter|owner` (omitted = both),
`page` ≥ 1, `limit` 1–50 (default 20). Pagination in the envelope.

**Every row carries `myRole`.** Same pattern the app already uses for disputes — branch the row
widget on it rather than making two calls.

#### 5c. `GET /bookings/:id/refund-requests` — history on one booking

Both parties; anyone else 403. Array, newest first, no pagination, no `myRole`.

#### 5d. `PUT /bookings/refund-requests/:requestId/decide` — the owner decides

```json
{ "approve": true }                                  // full amount asked
{ "approve": true, "amount": 25.00, "note": "…" }    // approve less
{ "approve": false, "note": "Item came back scratched" }
```

`amount` in **dollars**, capped at what was asked, ignored on a decline. `note` optional, ≤1000.

| | Status | Message |
|---|---|---|
| Not the owner | 403 | `Only the owner can decide this request` |
| Already decided | 409 | `This request has already been approved` / `… declined` / `… withdrawn` |
| Approve with zero | 400 | `Approve an amount above zero, or decline the request` |

```json
{ "request": { … }, "refunded": true, "refundedCents": 2500, "refundOutstanding": false }
```

**`refundOutstanding: true` means the decision stands but Stripe failed.** The approval is recorded
before the money is attempted and stays recorded. Tell the owner it went through and the transfer is
being retried — not that they need to do it again.

#### 5e. `PUT /bookings/refund-requests/:requestId/withdraw`

No body. Renter only, pending only. Anything else is **404**
`No pending refund request of yours was found on this booking` — one message for "not yours", "not
found" and "already decided", because those should not be distinguishable. Show it as-is.

#### 5f. The request document

```json
{
  "_id": "…", "booking": "…", "renter": "…", "owner": "…",
  "kind": "early_return",
  "status": "pending",
  "requestedCents": 4000,
  "approvedCents": 2500,
  "reason": "Returned the drill two days early, barely used it",
  "decision": { "by": "…", "actor": "owner", "at": "…", "note": "…" },
  "refund": { "attempted": true, "succeeded": true, "stripeRefundId": "re_…", "at": "…" },
  "createdAt": "…", "updatedAt": "…",
  "myRole": "renter"
}
```

`approvedCents` is absent until decided and **lower than `requestedCents` on a partial approval** —
show both so the renter sees what happened. `refund.error` replaces `succeeded: true` on failure.
`kind: "cancellation_balance"` rows arrive with a server-written `reason`; render it the same way.

#### 5g. No appeal screen, deliberately

A decline is final. The client's spec gives no escalation path, so the backend has none:
`GET /admin/refund-requests` is read-only and an administrator who overrides uses the existing admin
refund endpoint. **Do not build "appeal" or "escalate"**, and do not word the decline as "this will
be reviewed" — promising a review that does not exist is worse than saying no. "Contact support" is
the honest affordance.

---

### 6. Owner cancellation — owners still cannot cancel

Before November 2026 there was no endpoint at all; an owner whose van broke down had to email
support. There is one now, and **the app does not call it**.

#### 6a. `PUT /bookings/:id/owner-cancel` — multipart

| Field | |
|---|---|
| `reason` | one of `damaged_or_unavailable`, `theft`, `emergency`, `scheduling_conflict`, `other` |
| `explanation` | **required in every case**, 10–1000 chars |
| `evidence` | up to 5 files, optional — a photo of the broken item |

`explanation` is required even for a named reason: a bare category is not something an administrator
can review weeks later when the owner appeals. Say that on the form.

Allowed only from **`accepted`** or **`ready_for_handover`**. Once the renter has the item,
cancelling is not the remedy and the error says so.

**The renter is refunded in full** — rental, fees and taxes. Check `refundOutstanding` on the
response the same way as §3c.

#### 6b. The owner must be told about the strike — before they confirm

Every owner cancellation **counts as a strike by default**. An administrator excuses it afterwards;
nothing guesses at an emergency up front.

| | |
|---|---|
| First in a rolling 90 days | warning |
| Second | final warning |
| Third | **suspended from receiving new bookings for 30 days** |

Put this on the confirmation sheet, before the button, not in a toast afterwards. An owner who
cancels three times without being told what it costs has a legitimate complaint.

#### 6c. A suspended owner's listings

A suspension stops **new bookings**; it does not delist anything. The owner keeps full access to
manage, pause and edit. `ownerSuspendedUntil` on the user is a date read at booking time, so it
lapses on its own.

The renter's error says only that the item is not accepting bookings — **do not surface the reason**.
That an owner has been suspended for repeated cancellations is a disclosure about a third party.

---

### 7. Notifications — five new types, now arriving translated

| `type` | To | `data` |
|---|---|---|
| `booking_cancelled_refund` | owner | `bookingId`, `screen` |
| `refund_requested` | owner | `bookingId`, `requestId`, `screen` |
| `refund_approved` | renter | `bookingId`, `requestId`, `screen` |
| `refund_declined` | renter | `bookingId`, `requestId`, `screen` |
| `return_photo_reminder` | renter | `bookingId`, `screen` |

The three with `requestId` should deep-link to the request, not just the booking.

**`return_photo_reminder` should open the camera, not just the booking.** It arrives about 30
minutes before the rental is due back and exists to get the return photos taken — tapping it into a
booking detail screen that needs two more taps to reach the camera wastes most of its value. It is
sent once per booking and never repeats.

`booking_cancelled_refund` is separate from the existing `booking_cancelled` on purpose: an owner
cancelled on 30 hours before the start keeps part of the price **and** is being asked about the rest.
"X cancelled" alone leaves them to work that out from a balance statement later.

> ### The socket listener is fixed — thank you
>
> `chat_controller.dart` now reads `conversation_updated` with `type: "notification"`, so these
> arrive live. There is still no `notification` socket event and there will not be one; that routing
> is correct.

#### 7a. Notifications now arrive translated

Since 2026-11-17, `title` and `body` are rendered in **the recipient's own language**, taken from
their stored `language`. A French renter is told their booking was accepted in French even though
the owner who accepted it reads English.

**Nothing in the response shape changed and there is nothing you must do.** Keep displaying `title`
and `body`. Three keys are *added* to `data`, and you may ignore all three:

| Key | Example | For |
|---|---|---|
| `i18nKey` | `booking_request` | the catalogue entry that produced the row |
| `i18nLang` | `fr` | the language it was rendered in |
| `i18nParams` | `{"renterName":"Alex","itemTitle":"Scie"}` | the values, already formatted |

They exist for one case: a user switches language and wants their **existing** notification list
re-rendered. `title`/`body` alone can never do that, because they were frozen at send time — which
they have to be, since a push notification is drawn by the operating system and no app code runs
before it appears on the lock screen.

`return_photo_reminder` is **sending to real renters now**, in French where their profile says so.

---

### 8. Date of birth — the 18+ requirement

Built and **switched off**. Nothing is refused today. What you build is what lets the backend turn
it on.

#### 8a. `compliance.age`, on `GET` and `PUT /users/profile`

```json
"compliance": { "age": {
  "ageVerified": false, "needsDateOfBirth": true, "blocked": false,
  "minimumAge": 18, "mode": "off"
}}
```

**Three fields, three meanings. Do not collapse them.**

| Field | Means | App does |
|---|---|---|
| `needsDateOfBirth` | none on file | **ask** — a dismissible profile prompt |
| `blocked` | cannot rent or list right now | **refuse** — grey out Book and List |
| `ageVerified` | on file and clears 18 | nothing |

Today `needsDateOfBirth` is `true` for all 37 accounts and `blocked` is `false` for all of them —
which is why the prompt must be dismissible. `mode` (`off|new_accounts|all`) is the server's switch:
log it, don't branch on it; `blocked` already accounts for it.

It rides on the profile the app already fetches at launch, and on the **update** too — so a user who
has just supplied a date of birth sees the prompt clear without a second request.

#### 8b. Sending it

`POST /auth/register` and `PUT /users/profile` both accept `dateOfBirth` as an ISO date
(`"1995-06-15"`). Optional on both today. A field on the sign-up screen is what the backend waits for
before moving to `new_accounts`.

| | Message |
|---|---|
| under 18 | `You must be at least 18 to use Atussa` |
| future | `A date of birth cannot be in the future` |
| over 120 years ago | `That date of birth does not look right — check the year` |
| not a date | `Give the date of birth as a date, for example 1995-06-15` |

**An under-18 date is refused at every setting, including today's `off`** — so that message is live
now. Cap the picker at `today − 18 years`.

#### 8c. Where the gate bites when it is on

`POST /bookings` and `POST /items` answer **403**:

- `You must be at least 18 to rent or list an item. Add your date of birth to your profile to continue.`
  → route to the profile prompt.
- `You must be at least 18 to use Atussa.` → no prompt; there is nothing they can do.

**Signing in is never gated**, and neither is **editing an existing listing** — an owner who may no
longer list must still manage listings renters have already booked. Don't add a client-side block to
either.

---

### 9. Owner GST/QST declaration

Owner-facing, on the profile. **Changes no price today** — the tax base is unconfirmed with the
client — so this is a form, not a pricing change.

`PUT /users/profile`:

```json
{ "taxRegistration": { "isRegistered": true, "gstNumber": "123456789RT0001", "qstNumber": "1234567890TQ0001" } }
```

- `isRegistered` **required** inside the object → `Say whether you are registered for GST/QST`
- Numbers optional; `null` or `""` clears one
- `isRegistered: true` with neither number →
  `Give your GST/HST or QST number, or set isRegistered to false — a registration with no number cannot be used`

| | Shape | Example | Error |
|---|---|---|---|
| GST/HST | 9 digits + `RT` + 4 | `123456789RT0001` | `A GST/HST number looks like 123456789RT0001 — nine digits, RT, then four` |
| QST | 10 digits + `TQ` + 4 | `1234567890TQ0001` | `A QST number looks like 1234567890TQ0001 — ten digits, TQ, then four` |

Spaces, hyphens and case are normalised server-side — `123 456 789 rt0001` is accepted. Don't fight
the user's formatting.

**Reading it back**, `GET /users/profile` returns `declaredAt`, `verifiedAt`, `verifiedBy`,
`verificationNote` as well.

- **`verifiedAt` and friends are read-only.** Sending them is silently discarded, so an owner cannot
  verify themselves. Show a "Verified" badge if you like; never write it.
- **Re-declaring clears the verification.** If you show the badge, warn before saving that editing
  the number removes it.
- **Absent is not `false`.** No `taxRegistration` = never asked. `isRegistered: false` = said no.
  Render those differently — "Not set up" vs "Not registered".

A booking freezes the owner's status at creation as `booking.ownerTaxRegistration`. It will not
match the owner's current profile forever, and that is correct.

---

### 10. Two smaller gaps, and one pointer

- **Booking photo URLs expire.** Condition photos under `bookings/…` are private and served as
  signed URLs valid for **1 hour**, with **`photoUrlsExpireAt`** on every booking response. The app
  handles this for disputes (`evidenceUrlsExpireAt`) but not for bookings — so a booking detail
  screen left open, or restored from cache, shows broken images after an hour. Refetch on that
  timestamp, same as disputes.
- **Radius is capped at 500 km** on `GET /items`. Over that is a 400 naming the limit rather than
  silently returning everything. `distance` and `radius` are both accepted (`radius` wins); the app
  already sends both in different places, which is fine.
- **The catalogue is a separate document.** 12 categories, 88 subcategories, 31 item types,
  `GET /items/catalog`, `GET /items/classify`, and `?subcategory=`/`?itemType=` filters — the app
  references none of it yet. That is all in
  [Part 4](Part 4), not repeated here.

---

### 11. Plan for these, don't build them yet

Three backend switches are built and off. Each needs the app ready **before** it flips.

| Switch | What the app needs first |
|---|---|
| `STRIPE_CHARGE_MODEL=platform` — owners paid at the end of the rental instead of at capture | `paid_out` treated as paid. **Covered by §1.** |
| `PRICING_MODEL=2026-11` — a 15% markup replaces the 3%/$3.99 fee | The renter sees **one number plus the tax line**: no base price, no markup, no commission, no itemised fee, no "?" explainer. Drive it off `showRenterBreakdown: false` and the empty `atussaFeeExplainer` from `GET /payments/config` — don't hardcode. Backend and app must ship together. |
| `AGE_VERIFICATION=new_accounts` | A date-of-birth field at sign-up (§8b). |

---

### 12. French — 393 strings are already in your repo

The client supplied *Atussa French UI Translations* on 2026-11-17: 20 pages, 394 string pairs, for
Canadian French (fr-CA). It is almost entirely an app deliverable, and the app had **no
localization at all** — `flutter_localizations` was declared in `pubspec.yaml` and nothing used it.

#### 12a. What is already committed (`0fd1488` on `main`)

| File | What it is |
|---|---|
| `lib/l10n/app_en.arb` | 393 keys, the English from their document, each described with its source section |
| `lib/l10n/app_fr.arb` | the same 393 keys in fr-CA |
| `lib/l10n/app_localizations*.dart` | generated — 390 getters and 3 methods |
| `l10n.yaml` | points `flutter gen-l10n` at them |
| `pubspec.yaml` | `generate: true` under `flutter:` |

`flutter gen-l10n` has been run against your current `main` and succeeds.

#### 12b. Keys are namespaced by screen, and that is not cosmetic

**Five English strings take two different French translations depending on where they appear.** A
flat English-to-French map silently picks one and is wrong half the time:

| English | French | Key |
|---|---|---|
| Active | **Active** | `editListing_active`, `myListings_active` |
| Active | **En cours** | `bookings_active`, `status_active` |
| Add Item | **Ajouter** | `term_addItem_bottomNavigation` |
| Add Item | **Publier l'annonce** | `term_addItem_finalPublishAction` |
| Home Address | **Adresse principale** | `account_homeAddress` |
| Home Address | **Adresse de livraison** | `checkout_homeAddress` |
| Location | **Lieu** | `listingDetails_location` |
| Location | **Emplacement** | `filters_location` |
| Boost add | **Mise en vedette de l'annonce** / **Mise en vedette** | `boost_boostAdd`, `publish_boostAdd` |

Three keys take parameters:

```dart
AppLocalizations.of(context).listingDetails_messagePerson(name)
AppLocalizations.of(context).notifications_nameCancelledBookingItem(name, item)
AppLocalizations.of(context).notifications_nameHasRequestedRentItem(name, item)
```

The client wrote those placeholders in French (`[Nom]`, `[objet]`); they were renamed to the English
names, because ARB requires the same names in every locale or `gen-l10n` prints the literal `{nom}`
on screen.

#### 12c. What is yours to do

1. **Wire `MaterialApp`** — `localizationsDelegates: AppLocalizations.localizationsDelegates`,
   `supportedLocales: AppLocalizations.supportedLocales`, and a `locale` driven by the user's choice.
2. **Replace the literals.** 715 `Text()` widgets, roughly 313 distinct user-facing strings. The
   catalogue covers what appeared in two demonstration videos; anything it does not cover goes back
   to the client, which their own final checklist asks for.
3. **`language` on the wire — one behaviour changed, read this.** You send
   `Get.deviceLocale?.languageCode` at sign-up and at Google sign-in. The backend validates that
   field now. **A device locale is coerced, never refused**: a phone set to Spanish registers fine
   and is stored as English, and `fr-CA` is folded to `fr`. But `PUT /users/profile` — the explicit
   picker — **refuses** anything but `en` or `fr` with a 400, because there a third value is a bug
   rather than a preference. Send only `en` or `fr` from the settings screen.
4. **`GET /languages` now returns two languages, not fifteen.** It used to advertise Arabic, Hindi,
   Japanese and ten more, none of which has a translated string anywhere. If a picker is built from
   that endpoint it will shrink on its own; if it is hardcoded to four (their section 23 shows
   English / Francais / Espanol / Portuguese), drop it to two until the client supplies the others.
5. **Persist the choice across sessions** — their section 27 asks for it explicitly. Also send
   `Accept-Language: fr-CA`; a few endpoints return a ready-made label, and `GET /eco/my-impact` is
   the live one (badge names and the "12 km en voiture" line come back translated).
6. **Do not translate user-generated content** — listing titles and descriptions, messages, names,
   addresses. The client is explicit about this and the fixed list is not for them.
7. **Formatting**: `200,00 $`, `8 octobre 2026`, `2,5 km`, `TPS (5 %)` / `TVQ (9,975 %)` — note the
   space before `%` in French, and that `0` is **singular** in French (`0 reservation`, not
   `0 reservations`). `intl` is already a dependency; use `NumberFormat.currency(locale: 'fr_CA')`
   rather than concatenating a symbol.

#### 12d. Three statuses have no French yet

Their section 19 translates six booking statuses. The three added in November are not in their
document, so a French user will see an English status on an otherwise French screen until the
client supplies them: `ready_for_handover`, `awaiting_return`, `returned_awaiting_inspection`. It is
on the list that has gone back to them; use the English label meanwhile rather than inventing one.

#### 12e. Section 24 is a content problem, not a translation one

Their note, verbatim: the Help & Support screen holds unrelated credit FAQs, and the Privacy Policy
screen shows content for a **different app (ZIP)**. *"Do not translate, retain, or publish those
materials."* Confirmed still in `lib` — strings like `"Add to Dispute Letter"` and `"Access or
request a copy of your data."` Those screens need Atussa's own content, which the client is
supplying separately, not a French version of what is there.

---

### 13. Live since 5 December — three rules from the November brief

All three are **deployed**. Two of them change responses you are already reading, so this section
is ahead of sections 3 to 9 in priority despite its number.

#### 13a. A listing's exact address is now hidden &nbsp;— *response shape change*

Section 5.4 of their brief: the area before a booking is confirmed, the exact address after.

On any listing the caller is **not** entitled to, `location` now comes back like this:

```jsonc
"location": {
  "city": "Montreal", "province": "QC", "country": "Canada",
  "coordinates": { "lat": 45.5, "lng": -73.57 },   // rounded to 2 decimals, ~1.1 km
  "approximate": true,
  "approximateRadiusM": 1200
}
```

**`address` is absent, and so is `geo`.** The point is rounded, not exact.

| Who sees the exact address | |
|---|---|
| The owner | always, on their own listing |
| An administrator | always |
| A renter | once their booking on it reaches **`accepted`** — not while it is `pending`, and not after it is `cancelled` |
| Anyone else | never |

**What you have to do:**

1. **Draw a circle, not a pin, when `approximate` is true.** `approximateRadiusM` is the radius.
   A pin rendered from a rounded point looks exact and is up to a kilometre out, which is worse
   than an honest circle — that is the whole reason the flag is in the payload rather than left
   for you to infer.
2. **Do not render an empty address line.** Show the city, or your own "Exact address shown once
   your booking is confirmed".
3. **`distanceKm` is still exact.** It is computed before the point is rounded, so "2.3 km away"
   on a card remains accurate. Do not recompute distance from the rounded coordinates.
4. **The same masking applies to `booking.item.location`**, keyed on that booking's own status. A
   pending booking shows the area; an accepted one shows the address. So the address appearing is
   a *reason to refresh* the booking screen after acceptance.

**Send a token on browse if you have one.** `GET /items`, `/items/feed` and `/items/:id` now read
the `Authorization` header when it is present — they are still public and still work without it,
but an owner who sends no token will see their own listing masked. A stale or expired token is
ignored rather than rejected, so these never turn into a 401.

#### 13b. Contact details are blocked in listings and messages &nbsp;— *new 422*

Section 5.2. Links, email addresses, street addresses, seven or more digits and more than three
emoji in a row are refused in a listing's **title and description** and in **chat messages**.

```jsonc
// 422
{ "success": false,
  "message": "Phone numbers are not allowed. Keep the conversation in Atussa.",
  "errors": { "blockedBy": ["phone_number"] } }
```

- **`errors.blockedBy` is there so you can show French copy** rather than parsing the English
  message. The values are `link`, `email`, `street_address`, `phone_number`, `emoji_wall`.
- **Several rules can fire at once**, so `blockedBy` is an array — show them all, or someone fixes
  the phone number and is then refused for the link.
- **Messages are only filtered before a booking is confirmed.** Once the two parties have a live
  booking they have to arrange the handover, so addresses and numbers go through. Nothing for you
  to do; the backend decides.
- **The listing's own location fields are exempt.** This applies to title and description only.
- Expect the occasional complaint: `SKU 12345678` is refused, because their rule is seven or more
  digits and eight bare digits is a plausible number. That is their call to relax, not ours.

#### 13c. Report buttons on listings, messages and reviews

Section 7.6. Three new routes, all with the same body as the profile report you already send:

```
POST /items/:id/report
POST /reviews/:id/report
POST /chats/:id/messages/:msgId/report
```

```jsonc
{ "reason": "spam", "description": "optional, max 500" }
```

`reason` is the existing list: `spam`, `fake_profile`, `harassment`, `inappropriate_content`,
`scam`, `other`. **409** means this person already reported that exact thing; **400** means they
are trying to report their own. A message report fills in its conversation itself, so you need not
send `conversationId`.

The client asks for these explicitly as the appeal route for 13b — *"people will find ways around
the filter"* — so put the report button where someone would look after being blocked.

---

### 14. Live since 7 December — search order, listing rules, enforcement

#### 14a. Search results come back in a different order &nbsp;— *behaviour change*

Section 5.5. `sortBy` now defaults to **`relevance`**, not `createdAt`. An unparameterised
`GET /items` returns a different order than it did yesterday: distance, rating, price and listing
quality, with a paid boost as a lift rather than an override.

- **`featured: true`** is on every boosted listing. The client requires a label — EN "Featured",
  FR « Mis en avant ». It is a boolean so you render your own translated copy, like
  `errors.blockedBy`.
- **Boost no longer puts a listing first.** It used to sort above everything; now a boosted
  listing 40 km away ranks below a strong one 200 m away. If any screen assumes boosted listings
  lead the list, that assumption is gone.
- `sortBy=createdAt` still works if a screen genuinely wants newest-first — ask for it explicitly.
- `relevanceScore` is deliberately **not** returned. It is an internal ordering decision.
- `distanceKm` is unchanged and still exact: it is computed before the point is rounded for
  §13a's address masking, so "2.3 km away" stays accurate on a card whose pin is a circle.

#### 14b. Two new rules when creating or editing a listing &nbsp;— *new 422s*

Section 5.1, and they return the same `errors.blockedBy` shape as §13b.

| | |
|---|---|
| `quantity` above 1 | **400** — "One item per listing". One category per listing already held. |
| Owner-written terms | **422** — `own_deposit_terms`, `own_cancellation_terms`, `own_damage_terms`, `own_money_terms` |

The owner may not set their own money, deposit, cancellation or damage terms: *"$200 deposit
required"*, *"no refunds once booked"*, *"you pay for any damage"*. Atussa's policy applies to
every rental, and a listing that says otherwise is a contract the platform will not honour.

**`usageNotes` is a new optional field** (max 1000 characters) and it is where the permitted
guidance goes — *"indoor use only"*, *"please return it clean"*. Add it to the Add Item and Edit
Listing screens; without it owners have nowhere legitimate to put that text and will write it into
the description, where the same checks apply anyway.

Ordinary descriptions are unaffected: *"no damage, excellent condition"*, *"worth $2000 new"* and
*"$50 per day"* all pass. The rule is about an owner **setting terms**, not about mentioning money.

A listing that breaks §5.1 and §5.2 at once reports both in `blockedBy`, so show them all — fixing
the phone number and then being refused for the deposit is a bad experience you can avoid.

#### 14c. Ratings are real now

Every user and item rating had been `0` since launch — a string-vs-ObjectId bug in the aggregation
meant the average was computed over nothing and the zero was stored. Fixed and backfilled on
7 December: 6 users and 3 items now carry their actual ratings.

**If any screen hides a rating when it is 0, or treats 0 as "unrated", check it.** Those zeros
were wrong and are now real numbers. `averageRating` and `totalReviews` are the fields.

#### 14d. For the admin panel, not the app

`PUT /admin/users/:id/ban` now **requires** `reason` and `note` (minimum 10 characters), and so do
unban and the two new payout endpoints. The existing ban button will 400 until it sends them. Full
list in Swagger: `/admin/users/{id}/ban`, `/unban`, `/freeze-payouts`, `/unfreeze-payouts`,
`/actions`.

---

### 15. Accounts, legal and identity — new screens, nothing enforced yet

Section 6 of the brief. **Everything here is switched off**, so nothing you ship will refuse
anybody — but the backend already tells you what to ask for, and collecting it now is what makes
turning the switches on later a non-event rather than an outage.

#### 15a. `compliance` on the profile has three blocks now, not one

`GET /users/profile` returns:

```jsonc
"compliance": {
  "age":       { "needsDateOfBirth": true,  "blocked": false, "ageVerified": false },
  "residency": { "province": null, "allowed": false, "needsProvince": true, "blocked": false },
  "identity":  { "status": "unverified", "verifiedAt": null, "required": false }
}
```

**`needs*` means ask. `blocked` means refuse. They are different fields on purpose**, and today
every `needs*` is true for almost every account while every `blocked` is false. Prompt on the
first, never gate on it; gate only on `blocked`.

Why the prompts matter now, with the real numbers:

| | |
|---|---|
| Date of birth | **0 of 37** accounts have one |
| Province | **1 of 39** says Quebec; 25 say nothing, 12 say "Canada" |
| Identity | nobody has verified |

If the app starts collecting these, the client can turn each rule on without locking anyone out.
If it does not, every switch stays off indefinitely.

#### 15b. Province is now a real field, not free text

The backend normalises `"Québec"`, `"quebec"`, `"QC"` to `QC`, and treats a **country** as having
said nothing — twelve accounts currently have `province: "Canada"`, which is why. Send a province,
not a country. `compliance.residency.province` comes back normalised.

#### 15c. Legal documents — new endpoints

| | |
|---|---|
| `GET /legal` | current version of every document |
| `GET /legal/:slug?lang=fr\|en` | one document's text. **French unless English is asked for** — section 6.5, the reverse of the rest of this API |
| `GET /legal/pending` | what this member still has to accept |
| `POST /legal/accept` | record a tick |
| `GET /legal/my-acceptances` | their own history |

`POST /legal/accept` takes `{ slug, context, language }` where context is `signup`,
`publish_listing`, `booking` or `reaccept`. **There is no `version` field** — the server resolves
it, so a client cannot record acceptance of something the person never saw.

**Add the checkbox in three places** (their rules 1–3): account creation, publishing a listing,
and booking. The checkout checkbox already exists in the app but was never recorded anywhere, so
it needs wiring to this endpoint.

**Poll `GET /legal/pending` on launch.** When the client publishes a new version everyone has to
accept it again, and this is how the app finds out. It returns entries at every setting of the
switch, including today's, so you can build and test the whole flow before anything is enforced.

Nothing is published yet, so `GET /legal` returns an empty list until the client writes their
documents in. Build against that.

#### 15d. Identity verification — two endpoints

| | |
|---|---|
| `GET /users/identity` | status: `unverified`, `requires_input`, `processing`, `verified`, `canceled` |
| `POST /users/identity/session` | starts a check, returns `{ url, status }` |

Open the `url` in a browser or web view; Stripe hosts the flow. **The member comes back before
the check has finished** — the result arrives by webhook, so poll `GET /users/identity` on return
rather than assuming success. `processing` is a normal state and can last a few minutes.

A failed check carries `lastError` with Stripe's own reason — show it, or the member has no idea
what to fix.

Calling `POST .../session` twice returns the **same** session rather than starting a second one.
That is deliberate: each check costs the client about $2.

**Do not build an ID upload screen.** The existing `POST /users/identity-verify`, which uploads a
document to our own storage, is what this replaces — their section 0 says ID documents stay at
Stripe, not in the app.

---

### 16. The client answered everything on 9 December — three things are now your critical path

Section 15 told you these screens were worth adding. They are now **required**, and three of them
block the client from turning on rules they have already decided to turn on.

#### 16a. "tu", not "vous" — all 393 app strings

The client chose **informal "tu" everywhere**. Their two documents had contradicted each other and
they have now settled it in writing.

The 24 backend notification strings are converted already. **The 393 strings in your repo are
yours**, and it is not a find-and-replace:

| | |
|---|---|
| `votre` | becomes `ton`, `ta` or `tes` **depending on the gender of the next word** — `ton objet`, `ta réservation`, `tes annonces` |
| `vous avez` | `tu as` |
| `vous pouvez` | `tu peux` |
| `vous a envoyé` | `t'a envoyé` (elision before a vowel) |
| `Prenez` / `Laissez` / `Cliquez` | `Prends` / `Laisse` / `Clique` — the vous imperative ends `-ez` and carries no "vous" to search for |

A bulk `votre → ton` writes "ton demande", which is wrong in a way an English speaker reading the
diff cannot see. Search for `-ez` verb endings separately or you will miss every imperative.

#### 16b. Four rules are switched ON at the point of renting or listing — and you are the blocker

The client's instruction, verbatim: members may use the app **without** any check at sign-up or
login, but *"as soon as someone wants to rent an item or list an item"* they must first complete the
ID check, give a date of birth, give a full address, accept the terms, and be in Quebec.

That is exactly where the backend gates already sit. **The switches cannot be turned on until the
app can collect the data**, and today it cannot:

| What the gate needs | What the deployed app sends | Members who would pass |
|---|---|---|
| `dateOfBirth` | nothing — no field exists | **0 of 39** |
| `location.province` | `"Canada"` — a country | **1 of 39** |
| a terms acceptance | nothing — the checkbox is not wired | **0** |
| an identity check | nothing — no flow | **0** |

Until those four screens ship, turning the rules on means **nobody can rent or list anything**,
including the client. This is the thing holding up four decisions that have already been made.

Build against `compliance.*` on `GET /users/profile` — it prompts at **every** setting of the
switches, including today's `off`, so you can build and test the entire flow before anything starts
being refused. Gate on `blocked`, prompt on `needs*`; see §15a.

**Send a province, not a country.** `"Québec"`, `"quebec"` and `"QC"` all normalise to `QC`; a
country normalises to nothing.

#### 16c. Instant bookings now confirm themselves

`bookingType: "instant"` was advertised to you since launch and **never honoured** — every booking
came back `pending`. The client has confirmed instant should mean instant, and it now does.

- `POST /bookings` on an instant listing returns **`status: "accepted"`** with `acceptedAt` set.
  Not `pending`. If your UI shows "waiting for the owner" on the create response, it will be wrong.
- The **renter** gets the booking-accepted notification.
- The **owner** gets a new one, `instant_booking_owner` — "your item has been booked". Do not show
  Accept and Decline for it; there is nothing to decide.
- A manual listing is unchanged: still `pending`, still waiting.

#### 16d. One smaller change

`POST /bookings/quote` accepts an optional **`itemId`**. Send it. Without it the quote cannot read
that listing's own delivery fee and falls back to the flat $10, while the booking itself charges the
owner's figure — so the renter would be shown one price and charged another. Nothing differs today
(the only two listings with a fee both say $10), which is exactly why it is worth fixing now.

---

### 17. The money switches are LIVE as of 9 December — two things will break if you ignore them

The client confirmed the November pricing and that the owner is paid at the end of the rental. Both
switches are thrown in production. Neither needed new code, which is exactly why they can catch you
out: nothing in the API shape changed, only the numbers and one newly reachable status.

#### 17a. `paymentStatus` can now be `paid_out` — stop testing `=== "paid"`

`paid_out` has been in the status list since launch and **nothing ever wrote it**. It is reachable
now: a booking whose rental has ended and whose owner has been transferred their share reads
`paid_out`, not `paid`.

```dart
// WRONG — a paid-out booking reads as unpaid, and the app offers Pay Now on a settled rental
final isPaid = booking.paymentStatus == 'paid';

// RIGHT
const paidStatuses = {'paid', 'paid_out', 'partially_refunded'};
final isPaid = paidStatuses.contains(booking.paymentStatus);
```

The register already flagged `partially_refunded` for the same reason; this is the second value to
join that set. **Search the app for `== "paid"` and fix every one.** Nothing has written `paid_out`
yet only because no owner has finished Stripe onboarding — the day the first one does, every
unfixed check starts offering a second payment for a rental that is already settled.

#### 17b. The renter must now see ONE number, not a breakdown

Under the November model the renter sees the total plus the tax line and nothing else. No base
price, no markup, no commission, no itemised Atussa Fee, and **no "?" explainer** — the client's
instruction.

- `GET /payments/config` returns **`showRenterBreakdown: false`**. Read it; do not hardcode.
- `atussaFeeExplainer` now comes back **empty**. If your UI renders a "?" whenever that string
  exists, it will correctly disappear — but if it renders the icon unconditionally, you will show an
  empty tooltip.
- The full breakdown is **still in the response** and still correct. It is for owners and admins.
  Do not show it to a renter.

The numbers on a $100/day rental, so you can check against something real:

| | before | now |
|---|---|---|
| renter pays | $104.59 | **$132.22** |
| owner receives | $82.75 | **$85.00** |
| itemised fee shown to renter | "Atussa Fee $3.99" | **nothing** |

#### 17c. Owner-facing earnings

`ownerEarningsFor()` drives the "You earn $X/day" line on the Add Item screen, and the owner's share
is now a clean **85%** with no tax deducted — $85.00 on a $100/day listing, where it was $82.75. If
that figure is computed in the app rather than read from the API, it is now wrong.

#### 17d. What has NOT changed

- **A booking already agreed keeps its old price.** The breakdown is stored on the booking and never
  recomputed, so a rental from last month still refunds on last month's numbers. Do not recalculate
  a stored price client-side.
- Every endpoint, field name and status string is otherwise identical.

---

### 18. When the renter is charged has changed — three windows, and one needs a screen from you

Section 0 replaced "charge at booking" with three windows. Two are **live**. The third is built on
the backend and waiting on you.

| Booking made | What happens | Your side |
|---|---|---|
| under 48h before the start | charged immediately | nothing changes |
| 48h to 7 days | card **held** now, charged 48h before the rental | show the right sentence |
| more than 7 days | card **saved** now, charged 48h before the rental | **needs a new screen** |

#### 18a. `POST /payments/create-intent` now tells you which window it is

Three new fields on the response:

```jsonc
{
  "clientSecret": "pi_...",
  "chargeWindow": "authorize_then_capture",  // or "immediate" or "save_card"
  "capturesAt": "2027-06-05T13:00:00.000Z",  // null when charged now
  "authorizationOnly": true                   // true = held, not taken
}
```

**`authorizationOnly` is the one that matters to the renter.** "You will be charged $132.22" and
"we will hold $132.22 and take it on 5 June" are different sentences, and only you can say them. A
renter who sees a hold on their statement and was told they were charged will contact support.

#### 18b. The saved-card window needs a screen — `POST /payments/setup-card`

For a booking more than 7 days out, a card **hold cannot be used**: an authorization lasts about a
week and the rental is further away than that. So the card is saved instead.

1. `POST /payments/setup-card` with an optional `{ bookingId }`. It returns a `SetupIntent`
   `clientSecret` and **charges nothing** — `chargedNow` is always `false`.
2. Confirm that client secret with Stripe's SDK (`confirmSetupIntent`, not `confirmPayment`).
3. That is it. The backend charges the card 48 hours before the rental.

**Until this screen ships, a booking more than 7 days out is charged at booking time**, as it always
was. Nothing breaks; the renter just pays earlier than the client intends.

Tell the renter what they are agreeing to: their card is being saved and will be charged 48 hours
before the rental starts. Not now.

#### 18c. `POST /payments/methods` does not do what its name suggests

It stores `last4`, `brand` and an expiry **that you send**, with no Stripe involvement at all. Those
rows are labels: nothing verifies them and nothing can charge them. If you have been treating them
as saved cards, they are not.

A real saved card comes only from the `setup-card` flow above. `GET /payments/methods` returns both
kinds; the chargeable ones are the ones with a `stripePaymentMethodId`.

#### 18d. A declined charge gives the renter 24 hours

If the card fails 48 hours before the rental — expired, replaced, or the bank wants authentication
nobody can give it — the renter gets a `payment_failed` notification and **24 hours** to fix it.
After that the booking is cancelled automatically, the hold is released, and it does **not** count
against the owner.

So a booking can now move to `cancelled` with `paymentStatus: "failed"` without anybody touching it.
If your UI assumes a cancellation was somebody's decision, that assumption is now wrong.

---

### 19. Deposits and late returns are live — new fields on every booking read

Sections 2 and 3. All of this is deployed. None of it needs a new screen from you **except** where
marked, but several existing screens will now show wrong information if they ignore it.

#### 19a. `deposit` on every booking

Every booking read now carries:

```jsonc
"deposit": {
  "amountCents": 20000,          // 0 means no deposit on this listing
  "ownerSetAmount": true,        // false = the owner was never asked, NOT "they chose none"
  "holdUntil": "2027-06-08T...", // the rental's end + 3 days
  "holdWindowWarning": "...",    // a sentence, or null
  "exceedsHoldWindow": false
}
```

**`holdWindowWarning` is for the owner, on a pending booking, next to Accept.** Their §2.3 says warn
the owner *before he accepts* a rental longer than a hold can cover — so show it there, with the
Decline button, and not after. It is `null` once the booking is accepted, because a warning about a
decision nobody can take back is noise.

**`ownerSetAmount: false` means prompt, not "no deposit".** Of 28 listings only 3 carry an
owner-chosen amount; the rest hold a zero nobody typed. **The Add Item screen needs a deposit field**
— that is the one new thing here.

`depositHold` on the booking carries the live state: `pending`, `authorized`, `released`, `captured`
or `failed`, plus `capturedCents` when some was taken.

#### 19b. Paying now saves the card, and the renter is told by Stripe

When a listing has a deposit, `POST /payments/create-intent` adds `setup_future_usage` so the card is
saved — the deposit is held against it once the booking is paid. Stripe shows the mandate text in its
own payment sheet, so you do not have to write that copy, but do not be surprised by it appearing.

#### 19c. Late returns — a ladder, not a flat fee

| How late | Charged |
|---|---|
| under 1 hour | nothing |
| 1 to 5 hours | half a day |
| 5 hours onward | one day, plus another per further 24 hours |

At **exactly five hours it is a whole day**, so the charge doubles across that line. If you show an
estimate anywhere, use that shape.

#### 19d. "Item not returned" — `POST /bookings/{id}/not-returned`

**Owner only, and only an hour after the rental was due back.** Needs a button on the owner's booking
screen once the rental is overdue.

- It takes an optional `{ description }` and returns `{ disputeId, escalatesAt, hoursLate }`.
- It opens a **Dispute** with reason `item_not_returned` — so it shows up in the existing disputes
  UI. Nothing new to build there.
- It blocks nobody and charges nothing. 24 hours later the renter is blocked from renting and the
  deposit is settled automatically.

#### 19e. A renter can now be blocked from renting — handle the 403

`POST /bookings` returns **403** with a message naming the reason when the renter has an unreturned
item. Show that message rather than a generic error: it is what prompts them to return the item.

This is **not** a ban. `isBanned` is unchanged and still means a closed account. This is
`rentingBlockedSince`, it is reversible, and it is lifted by an administrator when the item turns up.

#### 19f. Bookings can now cancel themselves — twice over

Two paths end a booking with nobody pressing anything:

- **Payment failed** (§18d) — `status: "cancelled"`, `paymentStatus: "failed"`
- **Owner suspended** (§7.2, already live)

If your UI assumes a cancellation was somebody's decision, that assumption is wrong. Read
`cancelReason` — it is prefixed `[payment failed]` or `[owner suspended]`.

---

### 20. Two more things live: extensions, and the inspection reminders

#### 20a. "Request an extension" — a new screen each side

Section 3. The renter asks, the owner accepts, the extra days are priced as a normal rental.

| | |
|---|---|
| `POST /bookings/{id}/extension` | renter only, while the rental is live. Body `{ requestedEndDate, message? }` |
| `GET /bookings/extensions` | both sides, each row tagged `myRole` — same shape as `GET /disputes/my` |
| `PUT /bookings/extensions/{requestId}/decide` | owner only. `{ approve, note }` — **`note` is required to decline** |
| `PUT /bookings/extensions/{requestId}/withdraw` | renter only, while pending |

The request carries both figures and they are **different numbers**:

- **`extraCostCents`** — what the renter pays. Show this to the renter.
- **`ownerEarningsCents`** — what the owner gets. Show this to the owner on the Accept screen.

Showing an owner the renter's total invites them to think that is their share.

**Days are calendar days.** Asking for two more days adds two. If you compute a preview client-side,
do not divide milliseconds and take the ceiling — that reads as three.

**Handle the 409.** `POST .../extension` returns 409 when somebody else already has those dates, or
when a request is already pending. Both are normal, both have a readable message.

**Approving moves `endDate` and `totalDays` and nothing else.** `pricing` on the booking is
deliberately unchanged — the original rental keeps the figures it was agreed at, and the extension's
cost lives on the request. Do not recompute a total from `pricing` after an extension.

#### 20b. Inspection reminders — nothing to build, but expect the notifications

Section 9's 12h / 22h / 24h schedule, counted from `returned.at`. Live now.

- 12h and 22h go to the **owner** — nudges to inspect and report.
- 24h goes to **both**: the owner can no longer report, the renter learns nothing was reported.

They carry **`type: "inspection_reminder"`**, which is a new value in the notification type list. If
you switch on `type`, add a case or let it fall through to a default — the `title` and `body` are
already rendered in the recipient's language, so a default renders correctly.

**It is deliberately not `booking_completed`.** The booking is not complete when this arrives. If
you treat the close as completion, you will show a finished rental while the booking is still
`returned_awaiting_inspection`.

A reminder is **not** sent if a dispute is already open on the booking, so do not rely on the 24h
notice arriving for every rental.

---

### 21. Claims are live — and they are Disputes, so most of your screen already exists

Section 4. A claim **is** a dispute: it shows in `GET /disputes/my`, takes evidence through the
existing `POST /disputes/{id}/evidence`, and renders in whatever dispute UI you already have. What
is new is one field and five routes.

#### 21a. The new field: `claimStage`

`at_pickup`, `during_rental` or `after_return` — or **absent**, which is every dispute raised before
this shipped. Absent means "an ordinary dispute", not a claim, so do not default it to anything.

| Stage | Who raises it | Window |
|---|---|---|
| `at_pickup` | renter | 24h after handover |
| `during_rental` | renter | handover recorded, item not back |
| `after_return` | owner | 24h after the return |

#### 21b. The routes

| | |
|---|---|
| `POST /disputes/claims/open/{bookingId}` | `{ stage, reason, description, amountClaimedCents? }` |
| `GET /disputes/claims` | my claims, tagged `myRole` (`claimant` / `responding`) + `responseOverdue` |
| `PUT /disputes/claims/{id}/respond` | `{ text }` — the other party's single reply |

Admin panel only: `GET /disputes/admin/claims` and `PUT /disputes/admin/claims/{id}/decide`.

**Which reasons are valid depends on the stage**, and sending a mismatch is a 400 that names the
allowed ones. Drive the reason picker off the stage:

- `at_pickup` → `not_handed_over`, `item_not_as_described`
- `during_rental` → `stopped_working`, `item_not_as_described`
- `after_return` → `item_damaged`, `item_not_returned`, `late_return`

#### 21c. Show `suggestedRemedy`, but never as a promise

The open response carries:

```jsonc
"suggestedRemedy": {
  "refundCents": 13222,
  "basis": "The item was never handed over, so the rental did not start: ...",
  "unusedDays": 2,
  "apportionable": true
}
```

**This is what an administrator will consider, not what the renter is getting.** Nothing is refunded
on a claim alone. If you show the figure, show it as "what you are asking for" — a renter who reads
`refundCents` as a decision will contact support when the ruling differs.

When `apportionable` is `false` the figure is zero and meaningless — hide it rather than showing
"$0.00".

#### 21d. `amountClaimedCents` on a damage claim

Required for `after_return`, in **cents**, and **capped by the deposit held**. Asking above the cap
is a 400 with the cap in the message, not a silent reduction — show that message. The deposit figure
is already on the booking as `deposit.amountCents` (§19a), so you can cap the input before sending.

#### 21e. One claim per stage, per person

A 409 means they have already claimed at this stage. It does **not** mean they cannot claim at
another: a renter whose pickup complaint was settled can still claim when the item breaks. Do not
disable the button on the strength of one existing claim.

#### 21f. Notifications

Three new ones, all typed with existing values (`dispute_opened`, `dispute_resolved`), so your
existing handling works. `claim_opened` carries the 48-hour reply deadline in its body, already
formatted in the recipient's language.

---

### Checklist

**Claims** (§21)

- [ ] Drive the reason picker off `stage` — a mismatch is a 400
- [ ] Treat absent `claimStage` as "ordinary dispute", not a claim
- [ ] Show `suggestedRemedy` as the ask, never as the outcome; hide it when `apportionable` is false
- [ ] Cap `amountClaimedCents` against `deposit.amountCents` before sending
- [ ] Do not disable the claim button because one claim exists — stages are separate
- [ ] "Answer this claim" on the respondent's side, with the `respondBy` deadline visible

**Extensions** (§20a)

- [ ] "Request an extension" on the renter's booking screen (date picker + optional message)
- [ ] Accept/Decline on the owner's — showing `ownerEarningsCents`, not `extraCostCents`
- [ ] Require a note to decline (the API refuses a bare decline with 400)
- [ ] Handle the 409 for taken dates
- [ ] Do not recompute a booking total from `pricing` after an extension

**Inspection reminders** (§20b)

- [ ] Accept `type: "inspection_reminder"` without breaking your switch
- [ ] Do not treat the 24h close as completion

**Deposits and late returns** (§19)

- [ ] Deposit field on the Add Item screen — only 3 of 28 listings have one
- [ ] Show `holdWindowWarning` to the owner on a PENDING booking, beside Accept/Decline
- [ ] Treat `ownerSetAmount: false` as "ask", not "no deposit"
- [ ] "Item not returned" button on the owner's overdue booking screen
- [ ] Handle the 403 on `POST /bookings` for a blocked renter — show the message
- [ ] Stop assuming a cancellation was somebody's decision; read `cancelReason`

**Needed for the new charge windows** (§18)

- [ ] Show the right sentence from `authorizationOnly` — held vs charged
- [ ] New screen: `POST /payments/setup-card`, confirm with `confirmSetupIntent`
- [ ] Stop treating `POST /payments/methods` rows as chargeable cards
- [ ] Handle a booking that cancelled itself for non-payment

**Breaks today if unfixed** (§17)

- [ ] Treat `paid_out` as paid — search for `== "paid"` and fix every occurrence
- [ ] Hide the renter breakdown when `showRenterBreakdown` is false
- [ ] Do not render the "?" explainer when `atussaFeeExplainer` is empty
- [ ] Read the owner's earnings figure from the API, do not compute 82.75% in the app

**Critical path — the client is waiting on these** (§16)

- [ ] Convert all 393 French strings to "tu" (watch the `-ez` imperatives and `votre` gender)
- [ ] Date of birth field
- [ ] Province field — a province, never a country
- [ ] Terms checkbox at signup, publishing and booking, wired to `POST /legal/accept`
- [ ] Identity flow: open the hosted URL, poll `GET /users/identity` on return
- [ ] Handle `status: "accepted"` on the create response for instant listings
- [ ] Send `itemId` on `POST /bookings/quote`

**Prompts worth adding now, while nothing is enforced** (§15)

- [ ] Date of birth, province and identity prompts driven by `compliance.*.needs*` — never gate on them
- [ ] Terms checkbox at signup, at publishing and at booking, wired to `POST /legal/accept`
- [ ] Poll `GET /legal/pending` on launch
- [ ] Identity flow: open the hosted URL, then poll `GET /users/identity` on return
- [ ] Send a province, not a country

**Required now — live in production today**

- [ ] Search order changed: boosted listings no longer lead the list (§14a)
- [ ] Show the "Featured" / « Mis en avant » label on `featured: true` (§14a)
- [ ] Add the `usageNotes` field to Add Item and Edit Listing (§14b)
- [ ] Handle the new listing-rule 422s, same `errors.blockedBy` shape as §13b (§14b)
- [ ] Check any screen that treats a 0 rating as "unrated" — ratings are real now (§14c)
- [ ] Admin panel: ban/unban now require a reason and a note (§14d)

- [ ] Draw a circle when `location.approximate` is true, never a pin (§13a)
- [ ] Stop rendering an empty address line on a masked listing (§13a)
- [ ] Send the access token on browse requests so an owner sees their own address (§13a)
- [ ] Handle the 422 from the text filter, keyed on `errors.blockedBy` (§13b)
- [ ] Report buttons on listings, messages and reviews (§13c)

**Required now — two statuses are being written in production as you read this**

- [ ] Add `ready_for_handover`, `awaiting_return` and `returned_awaiting_inspection` to
      `BookingStatuses`, and a fall-through default for any unknown status (§2)
- [ ] Refresh a booking on resume — its status now changes with nobody tapping anything (§2)
- [ ] Fix `isPaid` — invert to the not-paid set (§1)
- [ ] Add the four missing `BookingPaymentStatuses` values

**Handover & return** (blocks the refund-request screens)

- [ ] `PUT /bookings/:id/handover` — button on both parties' screens
- [ ] `PUT /bookings/:id/return` — same
- [ ] Date-time picker bounded to `[now − 7d, now]`
- [ ] `PUT /bookings/:id/return/dispute` — worded as "flag for review"

**Cancellation**

- [ ] `cancellationConditions` on the booking confirmation screen
- [ ] `GET /bookings/:id/cancellation-quote` before confirming a cancellation
- [ ] Handle `refundable: false`, `apportionable: false`, `refundOutstanding: true`

**Refund requests**

- [ ] Renter: request (gated on `returned.at`), and withdraw
- [ ] Owner: approve / approve less / decline with a note
- [ ] Shared list from `GET /bookings/refund-requests`, branched on `myRole`
- [ ] Cap and 409 messages shown verbatim; no appeal button

**Owner cancellation**

- [ ] `PUT /bookings/:id/owner-cancel`, multipart with up to 5 evidence files
- [ ] Strike consequences on the confirmation sheet, before the button
- [ ] Renter-side booking error stays generic — never name the suspension

**Notifications**

- [x] ~~Fix the socket listener: `conversation_updated` / `type: "notification"`~~ — done
- [ ] Five new types, deep-linking on `requestId`, and `return_photo_reminder` into the camera
- [ ] Nothing to do for the translation: `title`/`body` already arrive in the reader's language (section 7a)

**French** (section 12)

- [ ] Wire `MaterialApp` with the delegates and `supportedLocales`
- [ ] Replace the literals — 715 `Text()` widgets, ~313 distinct strings
- [ ] Settings picker sends only `en` or `fr`; a third value is a 400 on `PUT /users/profile`
- [ ] Language picker drops to two until the client supplies Spanish and Portuguese
- [ ] Persist the choice; send `Accept-Language`
- [ ] fr-CA number, date and plural formatting (zero is singular)
- [ ] Replace the ZIP privacy and credit-FAQ content rather than translating it

**Profile**

- [ ] DOB prompt on `compliance.age.needsDateOfBirth`; Book/List blocked on `blocked`
- [ ] Picker capped at `today − 18 years`
- [ ] Owner GST/QST form, `verifiedAt` read-only

**Smaller**

- [ ] Refetch booking photos on `photoUrlsExpireAt`

---

Field-level reference is in `/api-docs.json`. The reasoning behind each policy is in `CLAUDE.md` —
*The booking lifecycle*, *Cancelling*, *Refund requests*, *Owner cancellation* and *Compliance*.


---

# Part 3 — Chat and realtime

*The socket contract: connecting, every event in both directions, and the five things that will bite you.*

*(Source: Part 3)*

Everything an app needs for messaging: live messages, sent/delivered/seen ticks, typing, online and last-seen.

- **API base:** `https://au2p3vkiqi.us-east-1.awsapprunner.com/api/v1`
- **Socket:** `https://d2gl4lhyqlw2e6.cloudfront.net` (socket.io v4, no path option needed) —
  **a different origin from REST**, and deliberately so; see the note below
- **Auth:** the access token from login, on both REST and socket
- **Swagger:** `/api-docs` (the "Chat" tag repeats the event list)

**Changed 2026-09-25** (all additive — nothing that worked before stops working):

1. `new_message` now carries **`conversationId`** as well as `conversation`, so every chat event
   names the conversation the same way. A client reading either key is fine.
2. Deleting a message now also emits **`conversation_updated`**, and the badge no longer counts a
   deleted unread message. A delete-triggered resync is no longer needed.
3. Ungraceful disconnects are detected in ~45 s instead of ~85 s, so an "Online" dot clears
   sooner. `presence_update` with `isOnline: false` always did fire — see §2.

---

### 1. Connect

Send the access token as `auth.token` (or an `Authorization: Bearer …` header).

```js
import { io } from "socket.io-client";

const socket = io("https://d2gl4lhyqlw2e6.cloudfront.net", {
  auth: { token: accessToken },
  // No transports option: this origin accepts WebSocket, so let socket.io negotiate.
});

socket.on("connect_error", async (err) => {
  // "Invalid or expired access token" -> refresh, then reconnect with the new one
  if (String(err.message).includes("token")) {
    socket.auth = { token: await refreshAccessToken() };
    socket.connect();
  }
});
```

Dart/Flutter uses the same events via `socket_io_client`:

```dart
final socket = IO.io(socketOrigin, IO.OptionBuilder()
    .setAuth({'token': accessToken})     // no setTransports — let it negotiate
    .build());
```

> **The socket origin is not the REST origin.** REST stays on App Runner, which answers a
> WebSocket upgrade with **403** at its proxy, before the server sees it — and `socket_io_client`
> on Android and iOS only ever speaks WebSocket, ignoring `transports` entirely, so against
> App Runner a mobile socket could not connect at all. That is why mobile chat was on REST
> polling for weeks.
>
> Sockets now go to a CloudFront distribution in front of the ECS/ALB service, which carries
> WebSocket natively and serves a trusted certificate. Verified 2026-10-07: health 200 over TLS,
> handshake fine, upgrade answering **101 Switching Protocols**. Both origins serve the same
> backend, so the same access token works on either.
>
> Do **not** force `transports`. Let socket.io negotiate — it will use WebSocket where it can and
> fall back by itself where it cannot.
>
> `d2gl4lhyqlw2e6.cloudfront.net` is a stopgap until the API has its own domain and certificate.
> Read it from config rather than hardcoding it, and a move costs you nothing.

On connect the server puts the socket into a room per conversation the user belongs to, so **messages arrive without any join call**. The token is checked at connect time, and banned or deactivated accounts are refused.

---

### 2. Events

#### Server → client

**Every event carries `conversationId`.** A message also carries its own `conversation` field
(the REST shape), and on `new_message` the two always hold the same value — read whichever you
prefer, but `conversationId` works on all six events.

| Event | Payload | Use it for |
|---|---|---|
| `new_message` | the message (see §4), plus `conversationId` | append to the open chat; bump the list |
| `conversation_updated` | `{ type: "conversation", conversationId, lastMessage, unreadCount, updatedAt }` | update the conversation list row + badge |
| `conversation_updated` | `{ type: "notification", notification }` | a notification, **not** a chat update — route it elsewhere |
| `messages_delivered` | `{ conversationId, messageIds, deliveredAt, recipientId }` | single tick → double tick |
| `messages_read` | `{ conversationId, messageIds, readAt, readerId }` | double tick → "seen" |
| `message_deleted` | `{ conversationId, messageId, deletedBy }` | remove the bubble |
| `presence_update` | `{ userId, isOnline, lastSeenAt }` | online dot / "last seen …" — fires **both** ways |
| `user_typing` / `user_stop_typing` | `{ userId, conversationId }` | typing indicator |

Real payloads, captured from a running server:

```jsonc
// conversation_updated — a chat update. unreadCount is YOUR count (a number, not a map)
{ "type": "conversation", "conversationId": "6ab0…",
  "lastMessage": { "content": "Hi Bob", "sender": "6ab0…", "createdAt": "2026-09-21T09:56:55.308Z" },
  "unreadCount": 1, "updatedAt": "2026-09-21T09:56:55.309Z" }

// messages_delivered — the recipient is connected, so your ticks go double
{ "conversationId": "6ab0…", "messageIds": ["6ab0…"],
  "deliveredAt": "2026-09-21T09:56:55.307Z", "recipientId": "6ab0…" }

// messages_read — they opened the chat; every listed id is now "seen"
{ "conversationId": "6ab0…", "messageIds": ["6ab0…", "6ab0…"],
  "readAt": "2026-09-21T09:56:55.901Z", "readerId": "6ab0…" }

// presence_update
{ "userId": "6ab0…", "isOnline": true, "lastSeenAt": "2026-09-21T09:56:55.106Z" }
```

**Presence fires on the way down too.** `isOnline: false` is emitted when a user's **last**
socket closes, to everyone they have a conversation with, so an online dot does turn back off
without leaving the screen. Two things to expect:

- With several devices, one of them closing emits nothing — the user is still online elsewhere.
- A clean close (app closed, `socket.disconnect()`) is immediate. A device that vanishes without
  a close frame — killed app, tunnel dropped, phone off network — is only noticed when a
  heartbeat goes unanswered, **up to ~45 s**. That is the price of not flapping people offline
  on a brief mobile stall.

**Deleting a message also emits `conversation_updated`**, right after `message_deleted`, so the
list row fixes itself: the preview falls back to the newest surviving message (`lastMessage` is
`null` when the last one is gone) and the badge stops counting a deleted unread message. You do
not need a resync on delete.

#### Client → server

| Event | Argument | Notes |
|---|---|---|
| `join_conversation` | `conversationId` **or** `{ conversationId }`, optional ack | Needed **only for typing**. Ack returns `{ ok: true }` or `{ ok: false, error }`; membership is checked server-side. |
| `leave_conversation` | `conversationId` **or** `{ conversationId }` | when the chat screen closes |
| `typing` / `stop_typing` | `{ conversationId }` | ignored unless you joined that conversation |
| `typing` with a flag | `{ conversationId, isTyping }` | `isTyping: false` is treated as `stop_typing`, so one event with a flag works too |

```js
// The id may be bare or wrapped — both are accepted, so you need not care which.
socket.emit("join_conversation", conversationId, (res) => {
  if (!res.ok) console.warn(res.error); // not a participant
});
socket.emit("typing", { conversationId });
socket.emit("stop_typing", { conversationId });          // or: typing with isTyping: false
```

**Emit as soon as `connect` fires.** Handlers are attached before the server touches the database, so
an event sent in the first milliseconds is not lost. This was not true until 2026-10-07: handlers went
on after a Mongo round trip, and an immediate `join_conversation` could be dropped with no ack at all.

**There is no `notification` event.** In-app notifications arrive as `conversation_updated` with
`type: "notification"` — see the server-to-client table above. A listener on `notification` is silent.

---

### 3. REST endpoints

All need `Authorization: Bearer <accessToken>` and answer with `{ success, message, data }`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/chats?archived=false` | conversation list (presence + unread included) |
| POST | `/chats` | start (or reuse) a conversation and send the first message — `{ participantId, itemId?, message }` |
| GET | `/chats/{id}/messages?page=1&limit=30` | message history |
| POST | `/chats/{id}/messages` | send — `{ content }` |
| PUT | `/chats/{id}/read` | mark the conversation read → `{ read, readAt }` |
| GET | `/chats/unread-count` | badge → `{ total, conversations }` |
| PUT | `/chats/{id}/archive` | hide the conversation from the default list |
| PUT | `/chats/{id}/unarchive` | bring it back (`GET /chats?archived=true` lists archived ones) |
| DELETE | `/chats/{id}/messages/{msgId}` | soft-delete your own message |
| POST | `/chats/{id}/messages/image` | send an image — `multipart/form-data`, file field `image`, optional `caption` |
| GET | `/users/{userId}/presence` | `{ userId, isOnline, lastSeenAt }` |

**Image messages.** `POST /chats/{id}/messages/image` is `multipart/form-data` with the file in the
field **`image`** and an optional text field **`caption`**. JPEG, PNG or WebP, **max 5 MB** — a wrong
field name, an unsupported type or an oversized file all answer **400** with a message that says which.
Everything after the upload is the text path, so receipts, `new_message`, `conversation_updated` and
notifications behave identically.

The message gains two fields, on the REST response, the socket event and in history alike:

```json
{
  "_id": "6ab61423bcde82db5bf416f4",
  "conversationId": "6ab6141fbcde82db5bf416da",
  "type": "image",
  "imageUrl": "https://zonerlost-media.s3.us-east-1.amazonaws.com/chat-photos/…jpg",
  "content": "optional caption, or \"\" when there is none",
  "isRead": false,
  "deliveredAt": "2026-09-25T06:26:42.043Z",
  "createdAt": "2026-09-25T06:26:41.998Z"
}
```

- **`type` is `"text"` or `"image"`.** Messages sent before this feature have no `type` field at all —
  treat a missing `type` as `"text"`.
- `content` holds the caption and is `""` for an image with no caption, so render on `type`, not on
  whether `content` is empty.
- `conversation.lastMessage` carries `type` too, so a conversation list can show "📷 Photo" for an
  uncaptioned image without fetching the message.
- `DELETE /chats/{id}/messages/{msgId}` works unchanged and also deletes the S3 object, so treat the
  `imageUrl` of a deleted message as gone rather than cacheable.
- **`imageUrl` is a plain public S3 URL** — fetch it directly, with no `Authorization` header, and it
  stays valid until the message is deleted. Handle an image-load failure gracefully anyway: if these
  ever move to expiring signed URLs, re-fetching the message is what will get you a fresh one.

**Message paging:** page 1 is the **most recent** 30 messages, ordered oldest → newest inside the page; page 2 is the 30 before those. `pagination` sits at the top level of the response, next to `data`.

---

### 4. Shapes

> **A field that has not happened yet is absent, not `null`.** A message gains `deliveredAt`
> only once delivered and `readAt` only once read, and `profilePhoto` is missing when the user
> has none. Test with `if (message.deliveredAt)`, never `=== null`.

**Message** — as returned by `POST /chats/{id}/messages` and sent as `new_message`. The
`conversationId` line is added by the **socket event only**; the REST response carries
`conversation` alone, and the two always match:

```json
{
  "_id": "6ab0ff676cb94bb72fa6d942",
  "conversation": "6ab0ff676cb94bb72fa6d932",
  "conversationId": "6ab0ff676cb94bb72fa6d932",
  "sender": { "_id": "6ab0ff666cb94bb72fa6d90d", "firstName": "Alice", "lastName": "T" },
  "content": "Are you free Saturday?",
  "isRead": false,
  "deliveredAt": "2026-09-21T09:56:55.357Z",
  "createdAt": "2026-09-21T09:56:55.358Z",
  "updatedAt": "2026-09-21T09:56:55.358Z",
  "__v": 0
}
```

**Conversation** (`GET /chats` → `data[]`)

```json
{
  "_id": "6ab0ff676cb94bb72fa6d932",
  "participants": [
    { "_id": "6ab0ff666cb94bb72fa6d90d", "firstName": "Alice", "lastName": "T",
      "isOnline": true, "lastSeenAt": "2026-09-21T09:56:54.943Z" },
    { "_id": "6ab0ff666cb94bb72fa6d914", "firstName": "Bob", "lastName": "T",
      "isOnline": false, "lastSeenAt": "2026-09-21T09:56:55.106Z" }
  ],
  "item": { "_id": "6ab0ff666cb94bb72fa6d91a", "title": "Drill", "photos": ["https://…/p.jpg"] },
  "lastMessage": { "content": "Are you free Saturday?", "sender": "6ab0ff666cb94bb72fa6d90d",
                   "createdAt": "2026-09-21T09:56:55.358Z" },
  "unread": 2,
  "unreadCount": { "6ab0ff666cb94bb72fa6d90d": 0, "6ab0ff666cb94bb72fa6d914": 2 },
  "archivedBy": [],
  "updatedAt": "2026-09-21T09:56:55.359Z"
}
```

- `participants` **includes you** — pick the other person by comparing `_id` with your own user id.
- `unread` is already scoped to the caller; prefer it over digging into `unreadCount`.
- `item` is present only when the conversation was started from a listing.

---

### 5. Building the UI

**Ticks.** One state machine per message:

| State | Condition |
|---|---|
| Sending | POST in flight |
| Sent ✓ | POST returned, no `deliveredAt` on the message |
| Delivered ✓✓ | `deliveredAt` set, or a `messages_delivered` carrying its id |
| Seen ✓✓ (blue) | `readAt` set, or a `messages_read` carrying its id |

Delivered means the recipient's app was connected — not that they looked at it. If they were offline, it flips as soon as they reconnect, and you get `messages_delivered` then.

**Chat screen**
1. `GET /chats/{id}/messages` for history.
2. `join_conversation` (for typing).
3. `PUT /chats/{id}/read` on open, and again when new messages arrive while open.
4. Append on `new_message`; update ticks on `messages_delivered` / `messages_read`.
5. `leave_conversation` on close.

**Conversation list.** Render from `GET /chats`, then patch rows on `conversation_updated` (`type: "conversation"`); update the online dot on `presence_update`. Badge: `unread` per row, `GET /chats/unread-count` for the app icon.

**Presence text.** `isOnline` → "Online", otherwise "Last seen {lastSeenAt}". Live updates come from `presence_update`; a value fetched over REST can be up to ~75 s stale after a server restart, which is deliberate so a crash can't leave people stuck "online".

---

### 6. Things that will bite you

- **You receive your own messages.** The sender is in the room too, so `new_message` fires for messages you just sent. De-duplicate by `_id` against what the POST returned.
- **`conversation_updated` carries two shapes.** Always check `type` before reading `conversationId`.
- **Tokens expire (15 min default).** An open socket keeps working, but reconnects fail until you refresh. Handle `connect_error` as in §1.
- **Blocked users:** sending returns **403** `"Cannot send messages to this user"`. Show it as a normal message, not an error dialog.
- **Not a participant:** any conversation endpoint returns **404** `"Conversation not found"`, and `join_conversation` acks `{ ok: false }`.
- **Deleted messages** are soft-deleted: they disappear from history and you get `message_deleted`, followed by a `conversation_updated` for the list row.
- **Presence is per user, not per socket.** A user on two devices only goes offline when the second one closes, and an ungraceful disconnect takes up to ~45 s to register (§2).
- **Never force the websocket transport.** The host refuses the upgrade (403); connect with polling as in §1.
- **A notification row is created only when you are disconnected.** While your socket is live you get `new_message` instead, so the notification list is not filled with one row per message.
- **Push notifications are not sent yet.** `POST /users/fcm-token` stores the token, but the server-side FCM send is still a stub, so nothing arrives while the app is closed. In-app notifications do arrive over the socket as `conversation_updated` with `type: "notification"`.

---

### 7. Quick test

Two accounts, two devices:

1. Both open the app → each sees the other's dot go green (`presence_update`).
2. A sends → B sees it instantly; A's tick goes double straight away.
3. B opens the chat → A's tick turns to seen.
4. Kill B's app, A sends → one tick. Reopen B → A's tick goes double.
5. B's list badge counts up while the chat is closed, and clears when opened.


---

# Part 4 — The rental catalogue and the Add Item picker

*The category tree, the free-text classifier, and the one 422 you have to handle.*

*(Source: Part 4)*

Backend, November 2026. Everything here is **additive**: the current app keeps working unchanged. You
can adopt it screen by screen.

Three endpoints matter to you. One is new behaviour on an endpoint you already call.

---

### 1. `GET /items/catalog` — the picker

Public, no auth. The whole tree in one call: **12 categories → 88 subcategories → 28 item types**.

(31 item types exist. Three are `prohibited` and are deliberately withheld from this endpoint — a
picker must not offer something it cannot file. They are visible to administrators, who otherwise
could not un-prohibit one.)

```json
[
  {
    "slug": "tools_home_improvement",
    "nameEn": "Tools & Home Improvement",
    "nameFr": null,
    "subcategories": [
      {
        "slug": "specialized_cleaning",
        "nameEn": "Specialized cleaning",
        "nameFr": null,
        "itemTypes": [
          {
            "slug": "pressure_washer",
            "nameEn": "Pressure washer",
            "nameFr": null,
            "eligibility": "allowed",
            "eligibilityNote": null
          }
        ]
      }
    ]
  }
]
```

**Store and compare `slug`, never a name.** The names are display only and the client will be
renaming them. A slug never changes; that is the whole point of it.

**`nameFr` is `null` everywhere right now.** The client has supplied no French display copy — every
document they sent is marked "English version for review". They fill it in through the admin panel,
so it will start appearing **without a backend deploy or an app release**. So: render
`nameFr ?? nameEn` and don't hardcode anything.

Cache it for a session. It is ~15 KB and changes rarely, but it *does* change — don't bake it into
the binary.

---

### 2. `GET /items/classify?title=…` — the suggestion

Public, no auth. Call it as the owner types the title on Add Item, debounced ~400 ms, from 2
characters.

```json
{
  "suggestions": [
    {
      "itemType": "pressure_washer",
      "itemTypeName": "Pressure washer",
      "subcategory": "specialized_cleaning",
      "category": "tools_home_improvement",
      "categoryName": "Tools & Home Improvement",
      "eligibility": "allowed",
      "eligibilityNote": null,
      "confidence": 0.85,
      "matchedOn": "power washer",
      "matchKind": "synonym"
    }
  ],
  "ambiguous": false,
  "unrecognised": false
}
```

#### The one field you must respect: `ambiguous`

**When `ambiguous` is `true`, show the choices. Do not pre-select the first one.**

This is not a style preference. "Kärcher" makes pressure washers, carpet cleaners *and* steam
cleaners, so the backend deliberately refuses to pretend it knows which. The client's own acceptance
criterion is that it "returns reasonable options instead of one falsely certain category". If you
auto-select the top suggestion, you have put the falsely certain answer back.

| State | What to show |
|---|---|
| `unrecognised: true` | Nothing matched. Let them pick manually from the catalogue. |
| `ambiguous: true` | A chooser with the 2–3 suggestions. Nothing selected. |
| otherwise | Pre-select the top suggestion, still editable. |

#### It works in French and English, in one field

No language switch, no locale parameter. `laveuse à tapis`, `shampouineuse` and `carpet cleaner` all
resolve to the same item type. Accents, case, plurals and single-character typos are handled
(`ponceusse` → sander), and a word inside a sentence is found (`looking to rent a paddleboard for
the weekend` → paddleboard). Mixed languages in one title work too.

#### `eligibility` — show it before they finish typing

| Value | What it means | What to do |
|---|---|---|
| `allowed` | Fine | Nothing |
| `conditional` | Listable, but the owner has requirements | **Show `eligibilityNote`.** It says what they have to satisfy — safety gear, a licence, registration |
| `under_review` | Not listable yet | Tell them, with the note |
| `prohibited` | Cannot be listed | Tell them **here**, not after they have filled in six more fields and uploaded photos |

Catching a prohibited item at the title field instead of at submit is the difference between a
two-second correction and a wasted five minutes.

---

### 3. `POST /items` and `PUT /items/:id` — two new optional fields

```json
{
  "title": "Kärcher K5 pressure washer",
  "category": "tools_home_improvement",
  "subcategory": "specialized_cleaning",
  "itemType": "pressure_washer"
}
```

`subcategory` and `itemType` are **new and optional**. They are exactly the fields
`/items/classify` returns, so you can copy the chosen suggestion straight across.

`category` now accepts **either** vocabulary — the 20 legacy slugs you send today (`tools`,
`sports`, `other`…) or a slug from the new catalogue. Both keep working indefinitely. If you send
only a legacy slug, the backend maps it to the new tree as best it honestly can.

#### Why send `itemType`

Because **eligibility can only be enforced against an item type**, not against words. Sending one
means the owner gets a clear, specific refusal at submit instead of a listing an administrator
removes a week later with no explanation.

#### The new response field: `taxonomy`

```json
{
  "_id": "…",
  "title": "Kärcher K5 pressure washer",
  "category": "tools_home_improvement",
  "taxonomy": {
    "category": "tools_home_improvement",
    "subcategory": "specialized_cleaning",
    "itemType": "pressure_washer",
    "source": "owner",
    "classifiedAt": "2026-11-10T14:22:05.113Z"
  }
}
```

Note the shape difference: you **send** `subcategory`/`itemType` flat, and you **read** them back
under `taxonomy`. (`location.coordinates` and `location.geo` already work this way.)

**Every field inside `taxonomy` can be `null`, and the whole object can be absent** on listings
created before this shipped. A listing whose legacy category was `other` has no honest place in the
new tree, and the backend says so with nulls rather than filing it somewhere plausible. Treat
`taxonomy?.category == null` as "uncategorised", not as an error.

`source` tells you who decided: `owner` (they picked it), `classified` (we worked it out from the
title), `legacy_map` (derived from the old category).

#### ⚠️ The one new error you have to handle: **422**

A prohibited or restricted item now gets:

```http
HTTP/1.1 422 Unprocessable Entity

{
  "success": false,
  "message": "This item cannot be listed on Atussa. Child car seats cannot be rented: safety recalls and crash history cannot be verified."
}
```

**Show `message` verbatim.** It is the policy reason and it is the only thing that tells the owner
why. A generic "something went wrong" here is actively worse than nothing — they will try again,
get the same result, and contact support.

422 and not 400 on purpose: the request was perfectly well formed. If your error handling branches
on status code, add 422 alongside 400; if it just reads `message`, you already work.

This applies to `PUT` too — editing a listing into a prohibited item is refused the same way.

---

### 4. `GET /items` — three ways to filter

```
GET /items?category=tools                     ← what you send today, unchanged
GET /items?category=tools_home_improvement    ← new vocabulary
GET /items?subcategory=power_tools            ← new
GET /items?itemType=drill                     ← new, narrowest
```

`category` takes either vocabulary and finds the right listings in both. A precise legacy slug is
translated to the level it actually means: `?category=cameras` returns Photography & video, not the
whole of Electronics & Technology.

`subcategory` and `itemType` combine with `category`, `search`, `city`, price, `condition` and the
location parameters. They are **narrow** — `?itemType=drill` returns only listings placed on exactly
that type.

> **Right now `?subcategory=` and `?itemType=` return nothing**, because the migration that places
> existing listings in the tree has not been run yet. The endpoints are live and correct; the data
> arrives when that script runs. `?category=` works in both vocabularies today. Don't build a
> subcategory filter UI as your only way to browse until that has happened.

---

### Suggested order of work

1. **`nameFr ?? nameEn` everywhere**, and handle `taxonomy` being null or absent. Both are one-liners
   and both will otherwise bite you later.
2. **Handle 422 by showing `message`.** Smallest change, biggest effect on a user who hits it.
3. **`/items/classify` on the title field**, with `ambiguous` respected. This is the feature.
4. **`/items/catalog` as the picker**, replacing the hardcoded 20 categories.
5. **Send `subcategory` + `itemType`** from the chosen suggestion.
6. **Subcategory / item-type filters in search** — last, once the migration has run.

Steps 1 and 2 are worth shipping on their own. Nothing else depends on them and nothing breaks if
the rest waits.

---

### Two things that are not ready, so you can plan around them

- **French display names: none yet.** Search already works in French (the French *synonyms* are
  seeded — those came from the client's own table); only the labels are missing. They arrive through
  the admin panel with no release on either side.
- **The alias dictionary is thin in places.** It holds what the client's specification listed — 53
  entries. Real gaps exist: "Mountain Bike - Trek 820" does not currently classify to `bicycle`,
  because `bike` is not in their table. An administrator adds it and it works on the next request,
  for every installed copy of the app, with no release. If you hit a term that obviously should
  resolve and does not, that is a dictionary entry to request, not a backend bug.


---

# Part 5 — Location, distance and nearby search

*Coordinates, radius units, `sortBy=distance`, and why most listings had no point.*

*(Source: Part 5)*

For the Flutter team, in reply to `backend-location-and-nearby-listings.md`.
Backend commit `378d144`. **Not deployed yet** — see [Status](#status) at the bottom before you
start testing against production.

Short version: **yes to everything you asked for, and all of it is built.** Two surprises worth
reading even if you skim the rest:

- `GET /items` has accepted `lat`, `lng` and `radius` all along. Nobody told you, and the Postman
  collection did not show it. Your question 4 was already half-answered before we started.
- Your `distance` param was being thrown away silently. It is now a real parameter.

---

### The quick table

| | |
|---|---|
| Radius unit | **kilometres**, on every endpoint, always |
| Default radius | **20 km**, applied server-side when you send a centre and no radius |
| Max radius | **500 km** — above that you get a 400 naming the limit |
| New sort | `sortBy=distance` on `GET /items` |
| New field on every item | `distanceKm` (number, or `null`) |
| New fields on `location` | `geoSource`, `geoPrecision` |
| `distance` param | now a working alias for `radius`, in km |
| Geocoding | automatic on `POST /items`, `PUT /items/:id`, `PUT /users/profile` |

---

### 1. Geocode item location server-side — done

`POST /items` and `PUT /items/:id` now geocode `address` + `city` + `province` + `country` into
coordinates whenever you do **not** send `location.coordinates`. If you do send them, they win and no
lookup happens — the manual-entry path keeps working exactly as it does today.

On `PUT /items/:id` the text you send is merged over what is already stored before the lookup, so
sending only `{ "location": { "city": "Laval" } }` geocodes "Laval, QC, Canada" and not the bare word
"Laval".

Two things to know:

**It can fail, and failure is not an error.** If the geocoder is down or the address does not resolve,
the listing still saves — just without coordinates, exactly as today. You will never get a 500 from
`POST /items` because a third-party geocoder had a bad minute. Check `location.coordinates` in the
response if you want to know whether it worked.

**It is not instant.** The geocoder is rate-limited to one request a second (the provider's policy),
and every result is cached for 90 days. A listing in a city nobody has listed in before adds up to
~1 second to that one `POST /items`; the second listing in that city is free. If you see an occasional
slow create, that is this, and it is deliberate.

### 2. Geocode profile location — done

`PUT /users/profile` does the same thing, with the same merge-over-stored behaviour. So the GPS-denied
fallback you described is now buildable: read the signed-in user's `location.coordinates` from
`GET /users/profile` and use it as the centre for the feed.

Note it will be `null` for existing users until they next save their profile. Only 1 of 37 users had a
point before this. A backfill that derives points for the existing 12 users who have usable city text
is written and ready — ask and it gets run. Build the fallback to tolerate `null`, regardless.

### 3. What `distance` did on `GET /items`

**Nothing.** It was not in the Joi schema for that route, and the validator runs with
`stripUnknown: true`, so it was deleted from the query before any code saw it. No error, no warning,
no effect. That is also why it never complained about having no reference point — it never existed.

**Don't stop sending it.** It is a real parameter now: an alias for `radius`, in kilometres. If you
send both, `radius` wins. Keep sending `distance` if that is less churn for you, but you now have to
send `lat` and `lng` with it for it to mean anything — without a centre there is nothing to measure
from and it is ignored.

### 4. `lat`/`lng`/`radius` + `sortBy=distance` on `GET /items` — yes, and `lat`/`lng`/`radius` were already there

This is the one to read twice.

**`GET /items` has accepted `lat`, `lng` and `radius` since before this request.** It was in the Joi
schema and applied in the service. It was missing from the Postman collection and under-described in
Swagger, which is on us — you had no reasonable way to know. So "fold near-me into the real search and
filter flow" was available the whole time, and it works with every other filter: category, price
range, condition, city, search, pagination, all of it.

What is new:

#### A circle instead of a square

The old filter was a bounding box: `radius / 111` degrees of latitude and longitude each way. That is
a square, not a circle. Asking for 20 km returned listings up to **28.2 km** away at the corners — 41%
further than requested — and it did the same thing on `/items/feed`, so your Explore on Map screen has
been showing pins outside its own radius this whole time.

It is now a real great-circle radius, backed by a geospatial index. 20 km means 20 km.

#### `sortBy=distance`

```
GET /items?lat=45.5017&lng=-73.5673&radius=20&sortBy=distance&category=tools&maxPrice=50
```

Nearest first. Three things about it:

- **It needs `lat` and `lng`.** Without them it quietly falls back to `createdAt` rather than erroring
  — a map screen that has not got a GPS fix yet should still show listings, not an error dialog.
- **`sortOrder` is ignored.** Furthest-first is not a thing anyone wants.
- **It is the only sort that does not put boosted listings first.** Every other order on this endpoint
  floats boosted listings to the top. For a distance sort that would mean a boosted listing 40 km away
  appearing above one 200 m away, which just reads as a broken sort. Worth knowing if your UI mentions
  promoted listings.

Combining `sortBy=distance` with `search` works, but the keyword match becomes a substring match
rather than a full-text one for that request only — the database cannot do full-text search and
distance ordering in the same query. Practically: no stemming, so `search=drills` will not match
"drill" on that one path. If precise keyword relevance matters more than distance ordering for a given
screen, drop `sortBy=distance` and keep the radius; the radius filter works with full-text search
normally.

#### `distanceKm` on every row

Every item in the response carries `distanceKm` whenever you sent `lat`/`lng`:

```json
{
  "_id": "...",
  "title": "Cordless drill",
  "distanceKm": 4.87,
  "location": {
    "city": "Montreal",
    "province": "QC",
    "country": "Canada",
    "coordinates": { "lat": 45.5032, "lng": -73.5698 },
    "geoSource": "geocoded",
    "geoPrecision": "city"
  }
}
```

- It is in **kilometres**, rounded to 2 decimals.
- It is `null` when the listing has no coordinates, or when you did not send a centre. Treat `null` as
  "unknown", not as 0 — a `0.0 km away` label on every card is a worse bug than no label.
- `/items/feed` now carries it on **all three** sections, not only `nearMe`, so you can show "4.9 km
  away" on a Popular or Recent card too.

#### `/items/feed` Near Me is now actually ordered by distance

It was a bounding box sorted by `createdAt`, so the first card in "Near Me" was the *newest* listing
in a 40 km square — which could easily be the furthest one in the section. It is nearest-first now.

#### One behaviour change to check in your code

`lat=0&lng=0` is now treated as **no location**, and both are ignored. It used to be accepted as a real
coordinate in the Gulf of Guinea, which matched nothing useful but did silently empty the results.
If any code path sends `0, 0` as an "unset" sentinel, it now degrades to an unfiltered list instead of
an empty one — which is almost certainly what you want, but worth knowing. Send nothing at all when
you have no fix, rather than zeros.

### 5. Street address or city-level? — send the street address, and we will tell you how exact it is

**Our recommendation: start sending `location.address` when you have it. Do not build a new screen for
it.**

The reasoning:

- Geocoding accuracy is dramatically better with a street line. City-only means **every listing in
  Montreal gets the identical coordinate** (45.5032, -73.5698 — city hall, effectively). Distances
  between two Montreal listings all read as 0.0 km, and a 5 km radius search either returns all of
  them or none, depending on where the renter is standing. That is not a usable "near me" at city
  precision inside a large city.
- Your privacy instinct is right, and it is a **display** decision, not a storage one. Store the
  precise point, and let the screen decide what to reveal. That is the normal pattern: a circle before
  booking, a pin after.

To make that decision possible without guessing, `location` now carries two extra server-maintained
fields:

| Field | Values | Meaning |
|---|---|---|
| `geoSource` | `"client"` \| `"geocoded"` | whether you sent the point or we derived it |
| `geoPrecision` | `"city"`, `"village"`, `"address"`, `"building"`, `"place"`, … | how exact it is |

So: `geoPrecision: "city"` → draw a circle and label it "Montreal", because that is genuinely all
anyone knows. `"address"` or `"building"` → you *may* draw a pin, and that is where your
reveal-after-booking rule applies.

Both are read-only. They are absent from every validator, so sending them does nothing — the server
maintains them alongside the coordinates so the two cannot drift apart.

If you would rather not touch the Add Item flow at all right now: city-level still works, it is a lot
better than the nothing we had, and the `geoPrecision` field means you can ship the circle today and
the pin later without a server change.

### 6. Radius units and default — kilometres, 20, and keep it client-supplied

- **Kilometres.** Everywhere, on every endpoint, always. It was km before too; it just was not written
  down anywhere, which is a fair complaint.
- **Default 20 km**, applied server-side when you send a centre and no radius. You can stop sending
  `radius=20`; it is the default. Sending it is harmless.
- **Capped at 500 km.** Over that you get a 400 that names the limit. This exists specifically so that
  a client that sends metres by mistake (`radius=20000`) gets told, instead of silently receiving the
  entire database as "nearby" — which is what used to happen.
- **Keep it client-supplied.** A fixed server default would mean we ship a backend change every time a
  screen wants a different radius, and your map screen and your search tab will plausibly want
  different ones. The server default is just the fallback.

---

### Why most listings still have no coordinates, and what we did about it

You were right that it is close to zero: **8 of 28 listings and 1 of 37 users** had a point.

Geocoding fixes it going forward. For what already exists, a backfill script is written. Mirroring
existing points into the new indexed field has been run. Deriving points for the records that have
none is **not yet applied** — it resolves 12 more listings and 3 more users (Montreal, Toronto,
Shefford).

The rest cannot be helped by any geocoder, because the stored text is not a place: `"Islamabad,
Canada"` (×7), `"g txyc"`, `"isb"`, `"ngtjh"`, `"shefford"` with the province field set to `"Canada"`.
Those are test records. They will miss, and that is the correct answer — which brings us to the one
thing we would ask of you.

#### Please validate `city` on the client

A wrong coordinate is much worse than no coordinate. A listing with no point is invisible to nearby
search — a missing feature. A listing with a *wrong* point claims to be 20 minutes away and is not —
a broken product and a wasted trip.

We hit this hard. The first version of our geocoder took the provider's first answer, and against the
real database it put **Montreal listings in Costa Rica** and **Toronto listings in Newfoundland**, and
reported both as successes. Two causes:

1. Records here store `province: "Canada"` next to `country: "Canada"`, so the query read
   `"Montreal, Canada, Canada"` — and the provider answered with a neighbourhood called Montreal in
   Costa Rica.
2. Any result type was accepted, so `"Toronto, Canada"` matched Toronto Street Park in St. John's,
   2,000 km out.

Both are guarded now: the query is cleaned, and a city lookup can only ever return a place — never a
bank, a hotel, a park or a school whose name happens to contain the city. The junk above now misses
honestly.

But the cheapest fix is upstream: **a non-empty `city` of a couple of characters is not a city**, and
a `province` that says "Canada" is not a province. A little client-side validation on the Add Item and
Edit Profile forms would stop these from being created at all, and it makes every listing findable
instead of silently invisible.

---

### What this does **not** change

- **No new endpoint.** `GET /items` and `GET /items/feed` are the same two routes with better
  parameters. Nothing you call today breaks.
- **`city` string matching still works** exactly as before, unanchored and case-insensitive. You can
  use it alongside the radius or instead of it.
- **No new required parameters.** Everything above is optional; omitting all of it gives you today's
  behaviour.
- **Boost still floats to the top** on every sort except `sortBy=distance`.

### Status

**Built, type-checked and tested — not deployed.** Verified by 52 checks against the real database,
including the specific 28.2 km case the old bounding box got wrong.

Two things need to be run before you test against production, and both need the account owner:

1. The deploy itself.
2. The optional geocode backfill for the 12 listings and 3 users that have usable city text (your
   testing will be more convincing with it; it is not required for the code to work).

Until the deploy lands, `distance` is still silently dropped and the radius is still a square on
production. Ask for a shout when it is live.

### Suggested order on your side

1. Pull the GPS helper out of `home_explore.dart` and call it from `BrowseItemsController.onInit()`,
   as you planned. Nothing server-side blocks this.
2. Add `lat`/`lng`/`radius`/`sortBy=distance` to `browseItems()` in `item_api_service.dart`. Keep
   `distance` if you prefer the name — just send a centre with it.
3. Read `distanceKm` onto `ItemModel` and show it on the cards. Handle `null`.
4. Read `geoPrecision` and decide circle vs pin per listing.
5. Add the profile-coordinates fallback for GPS-denied. Tolerate `null` — most profiles still have no
   point.
6. Start sending `location.address` from the saved-address path, which already has the field.
7. Validate `city` and `province` on the Add Item and Edit Profile forms.


---

# Part 6 — Condition photos and signed URLs

*Why booking photos are private, and the one rule about never storing a signed URL.*

*(Source: Part 6)*

For the Flutter team, in reply to `backend-booking-photos-403.md`.
Backend commit `9b895bf`. **Not deployed yet** — see [Status](#status).

You were right on every point, including that it was purely an S3 permissions problem on our side.
Thanks for re-flagging it with a live repro; that made it a five-minute diagnosis instead of an
afternoon.

**The answer to your question: signed URLs, not public-read.** So it's the `identity-docs/` /
dispute-evidence pattern, which means the client handling you flagged as different does apply. Details
below, and it's less work than you might expect.

---

### What you need to change

One thing, and it's small: **URLs expire after 1 hour, so cache them per-session, not forever.**

Every response that contains a booking now also contains `photoUrlsExpireAt`:

```json
{
  "_id": "6ac33a8d5caac1c759b5d403",
  "status": "completed",
  "preRentalPhotos": [
    "https://zonerlost-media.s3.us-east-1.amazonaws.com/bookings/6ac33a.../pre-rental/f5178dd5-...?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=..."
  ],
  "postRentalPhotos": [],
  "photoUrlsExpireAt": "2026-10-28T16:30:00.000Z"
}
```

Rules:

- **Use the URL exactly as given.** Don't strip the query string — the signature lives in it.
- **Don't persist them.** They're dead after an hour. Treat them like a session token, not an asset
  path.
- **Past `photoUrlsExpireAt`, re-fetch the booking**, not the image. Re-requesting an expired URL gives
  you a 403 that looks identical to the bug you just reported. Re-fetching the booking gives you fresh
  URLs.
- `photoUrlsExpireAt` is **absent** when a booking has no photos at all. Don't assume it's there.

Your tap-to-retry change is worth keeping — it's exactly the right fallback — but note it only helps
if the retry re-fetches the *booking*. A retry that just re-requests the same expired URL will fail
forever. If `_bookingPhotoThumb` currently evicts the cache entry and re-requests the stored URL, point
it at a booking refresh instead.

Practically, for your bottom sheet: the URLs are fresh the moment the sheet opens, and an hour is far
longer than anyone keeps a booking detail sheet open. If you want to be thorough, compare
`photoUrlsExpireAt` to `DateTime.now()` when the sheet reopens and refresh the booking if it's past.
If you want to do nothing, the common path already works.

### Which endpoints sign them

All of them. The response shape doesn't depend on which endpoint produced it:

| Endpoint | |
|---|---|
| `GET /bookings/:id` | signed |
| `GET /bookings/sent` | signed |
| `GET /bookings/received` | signed |
| `POST /bookings/:id/pre-photos` | signed in the upload response |
| `POST /bookings/:id/post-photos` | signed in the upload response |
| `PUT /bookings/:id/accept` · `/decline` · `/cancel` · `/complete` | signed |
| `POST /bookings` | no photos yet, but same shape |

So the strip renders immediately after an upload too, which it didn't before — the upload response
carried the same dead raw URL.

Admin panel booking screens get the same treatment.

### Why signed rather than adding `bookings/*` to the bucket policy

You offered both and said either was fine, so here's the reasoning in case it matters to you later.

These are **damage records**. Their whole purpose is to settle an argument about who scratched what,
and in practice they show the inside of someone's home, their car interior, their belongings — the
same category as dispute evidence, which is already private. Quite often the *same photo* ends up
attached to a dispute.

Public-read would have been one line in a bucket policy. But public on S3 means permanent,
unauthenticated and world-readable: anyone who ever sees that URL keeps access forever, and there is no
taking it back. The audience for these is two people and an admin. `item-photos/` and
`profile-photos/` are public because browsing requires it; a photo of the dent in someone's van does
not.

It also means one rule across the codebase instead of two — booking photos and dispute evidence now go
through the same signer, with the same TTL and the same expiry field name pattern
(`photoUrlsExpireAt` / `evidenceUrlsExpireAt`).

### Existing photos

**They work.** Nothing was re-uploaded and nothing moved. The four objects already in the bucket —
including the one from your repro — start rendering the moment this deploys, with no client release,
exactly as you expected. We verified a signed URL for one of your existing objects returns 200 with
the real image.

### What we verified

A new test suite hits **real S3 with real objects**, deliberately, because this is the second time this
class of bug has shipped. Every in-process assertion about this code passed for a month while every
single photo 403'd — the upload returned 200, the database was correct, the response body was correct,
the type-check was clean. Only fetching the URL the API itself returned would have caught it, which is
what your repro did and our tests didn't.

33 checks, all passing, including:

- the raw stored URL still answers **403** — asserted as a *requirement*, not a defect
- the signed URL returns **200** with the object
- `item-photos/` and `profile-photos/` are still public and unchanged
- the database still stores the **raw** URL (storing a signed one would permanently break photo
  deletion, since the delete path recovers the S3 key from the URL)
- signing an already-signed URL is a no-op — otherwise a double-sign produces a 403 that looks exactly
  like the original bug
- a caller who is neither renter nor owner still gets 403 on the booking — that check is what makes
  signing safe in the first place
- and, checked against the source, that **no** booking-returning method forgot the signer. That one
  found a path we'd missed.

### Unrelated, but while we were in there

`POST /bookings/:id/pre-photos` is **owner-only**, and so is `post-photos`. That's unchanged, and
deliberate — the owner documents the condition. But both parties can *read* them, which is the point:
the renter needs to see what they're being held to.

Also unchanged: pre-rental photos require the booking to be `accepted`, post-rental require
`completed`. If you're seeing a 400 on an upload, that's the reason and the message says which.

### Status

**Built, tested and committed — not deployed.** Until the deploy lands, production still returns raw
403ing URLs, so don't take a failure as a regression in your retry logic.

The deploy needs the account owner to run it; it's queued alongside the location/nearby-listings work
(Part 5). We'll confirm when both are live.


---

# Part 7 — French

*What the backend translates, what the app still owns, and the "tu" conversion.*

*(Source: Part 7)*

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

### 1. What the backend now does

#### 1a. Notifications arrive in the recipient's language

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

#### 1b. Money and dates follow section 27

`200,00 $` and `8 octobre 2026` in French; `$200.00` and `October 8, 2026` in English. Both come
from `Intl` with Node's full ICU, so there is no month table and **no new npm dependency** (which
could not ship through the crane-append deploy anyway).

One trap worth knowing before writing an assertion: the space before the `$` is a **no-break space**
(U+00A0), not the space on your keyboard. `"200,00 $" === formatMoney(20000, "fr")` is false for a
reason that is invisible on screen.

#### 1c. Amounts stay in cents until the reader is known

`cancellation.service.ts` and `refund-request.service.ts` each had a local
`dollars()` writing `$12.34`, and built English sentences that were handed to the notification
layer fully formed. Those are gone. `settlementMessage()` now returns a catalogue key and integer
cents; the sentence is assembled where the reader's language is known.

#### 1d. French plural rules

French and English disagree about zero — the client's own section 11 spells it out:
`0 réservation`, `1 réservation`, `2 réservations`. `plural()` in `src/i18n` applies the right rule
per language, and the review notification uses it (`1 étoile` / `3 étoiles`).

#### 1e. Two things that were quietly broken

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

#### 1f. Eco badges and the dashboard equivalence

`GET /eco/my-impact` returned `label: "Eco Starter"` and `equivalence: "12 km by car"` ready-made.
Both are now localized from the client's own section 13 wording (*Éco-débutant*, *Éco-engagé*,
*Héros de la planète*, *Légende de l'impact*, *12 km en voiture*), chosen by `Accept-Language` or
`?lang=`. The response shape is unchanged — `label` is still one string.

Their note on that section is worth keeping in view: badge names should be localized **unless** they
become officially approved programme names, at which point they become proper nouns and stop being
translated.

#### 1g. Verified

`scripts/i18n-run.cjs` — 35 offline checks plus the end-to-end ones against the real database:
two users, one French and one English, sent the same notification and asserted to receive different
text. It also prints which French strings are the client's own and which are ours awaiting
approval, so that list cannot quietly become permanent.

---

### 2. What the app has, and what it has to do

#### 2a. You have a generated string catalogue

| File | What it is |
|---|---|
| `lib/l10n/app_en.arb` | 393 keys, the English from the client's document, with descriptions naming the source section |
| `lib/l10n/app_fr.arb` | the same 393 keys in fr-CA |
| `l10n.yaml` | points `flutter gen-l10n` at them |
| `pubspec.yaml` | `generate: true` added under `flutter:` |

`flutter gen-l10n` has been run and succeeds — `lib/l10n/app_localizations*.dart` holds 390 getters
and 3 methods that take parameters.

#### 2b. Keys are namespaced by screen, and that is not cosmetic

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

#### 2c. Three keys take parameters

```dart
AppLocalizations.of(context).listingDetails_messagePerson(name)
AppLocalizations.of(context).notifications_nameCancelledBookingItem(name, item)
AppLocalizations.of(context).notifications_nameHasRequestedRentItem(name, item)
```

The client wrote these with French placeholder names (`[Nom]`, `[objet]`); they were renamed to the
English ones, because ARB requires the same placeholder names in every locale and `gen-l10n`
otherwise prints the literal text `{nom}` on screen.

#### 2d. What is left for you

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

### 3. The three booking statuses with no French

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

### 4. What the client still owes — send this back to them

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

### 6. The catalogue workbook (`..._EN_FR_v2.xlsx`, revised 2026-11-12)

**Use v2 and discard v1.** They differ in four sheets, and v2's Read Me adds four rules that v1 has
no equivalent of. v1 also says "67 item labels" where v2 says 68, and its UI strings use *vous*
where v2 uses *tu* — which is the conflict in 6c.

#### 6a. What it filled in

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

#### 6b. 46 item types they describe that we do not carry

3D printers, bounce houses, arcade cabinets, air conditioners, augers, coolers and the like. They
are translated in the workbook and left out of the seed rather than kept as dead keys. If the
catalogue ever grows into them the French is already written — the workbook is the place to look.

#### 6c. The conflict: *tu* or *vous*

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

#### 6d. The 275 search aliases are **not** imported, deliberately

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

#### One thing in their document answers an open question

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



---

# Appendix — every endpoint available to the app

Grouped as the Swagger tags group them. `GET /api-docs.json` is the live source; this is a snapshot
taken 10 December 2026.


## Auth (13)

| Endpoint | What it does |
|---|---|
| `POST /auth/change-password` | Change password (authenticated users only) |
| `POST /auth/forgot-password` | Request password reset OTP |
| `POST /auth/google` | Login or register with Google |
| `POST /auth/login` | Login with email and password |
| `POST /auth/logout` | Logout user |
| `POST /auth/phone/resend-otp` | Resend OTP to phone number |
| `POST /auth/phone/send-otp` | Send OTP to phone number (phone login / registration) |
| `POST /auth/phone/verify-otp` | Verify phone OTP and login |
| `POST /auth/refresh-token` | Refresh access token |
| `POST /auth/register` | Register a new user |
| `POST /auth/resend-verification` | Resend email verification OTP |
| `POST /auth/reset-password` | Reset password using OTP |
| `POST /auth/verify-email` | Verify email with OTP |

## Bookings (26)

| Endpoint | What it does |
|---|---|
| `POST /bookings` | Create a booking request |
| `GET /bookings/{id}` | Get booking details |
| `PUT /bookings/{id}/accept` | Accept a booking request (owner only) |
| `PUT /bookings/{id}/cancel` | Cancel a booking (renter only) |
| `GET /bookings/{id}/cancellation-quote` | What cancelling right now would refund |
| `PUT /bookings/{id}/complete` | Mark booking as completed (owner only) |
| `PUT /bookings/{id}/decline` | Decline a booking request (owner only) |
| `POST /bookings/{id}/extension` | Ask to keep the item longer |
| `PUT /bookings/{id}/handover` | Confirm the item actually changed hands |
| `POST /bookings/{id}/not-returned` | Report that the item has not been returned |
| `PUT /bookings/{id}/owner-cancel` | Owner cancels a booking they had accepted |
| `POST /bookings/{id}/post-photos` | Upload post-rental photos (owner only) |
| `POST /bookings/{id}/pre-photos` | Upload pre-rental photos (owner only) |
| `POST /bookings/{id}/refund-request` | Ask the owner for a refund after an early return |
| `GET /bookings/{id}/refund-requests` | Refund requests on one booking |
| `PUT /bookings/{id}/return` | Confirm the item actually came back |
| `PUT /bookings/{id}/return/dispute` | Contest the recorded return time |
| `GET /bookings/extensions` | Extension requests, both sides |
| `PUT /bookings/extensions/{requestId}/decide` | Approve or decline an extension |
| `PUT /bookings/extensions/{requestId}/withdraw` | Withdraw an extension request |
| `POST /bookings/quote` | Calculate price quote before booking |
| `GET /bookings/received` | Get bookings received as item owner |
| `GET /bookings/refund-requests` | My refund requests, from either side |
| `PUT /bookings/refund-requests/{requestId}/decide` | Approve or decline a refund request (owner only) |
| `PUT /bookings/refund-requests/{requestId}/withdraw` | Withdraw a pending refund request (renter only) |
| `GET /bookings/sent` | Get my bookings as renter |

## Chat (11)

| Endpoint | What it does |
|---|---|
| `GET /chats` | Get my conversations |
| `POST /chats` | Start a new conversation or get existing one |
| `PUT /chats/{id}/archive` | Archive a conversation |
| `GET /chats/{id}/messages` | Get messages in a conversation |
| `POST /chats/{id}/messages` | Send a message in a conversation |
| `DELETE /chats/{id}/messages/{msgId}` | Delete a message (sender only, soft delete) |
| `POST /chats/{id}/messages/{msgId}/report` | Report a message |
| `POST /chats/{id}/messages/image` | Send an image as a message |
| `PUT /chats/{id}/read` | Mark all messages in conversation as read |
| `PUT /chats/{id}/unarchive` | Unarchive a conversation |
| `GET /chats/unread-count` | Unread message badge for the current user |

## Dashboard (1)

| Endpoint | What it does |
|---|---|
| `GET /dashboard` | Get my dashboard stats |

## Disputes (9)

| Endpoint | What it does |
|---|---|
| `POST /disputes` | Submit a dispute for a booking |
| `GET /disputes` | Get all disputes (admin only) |
| `GET /disputes/{id}` | Get dispute details |
| `PUT /disputes/{id}/cancel` | Cancel a dispute (reporter only, open disputes only) |
| `POST /disputes/{id}/evidence` | Upload evidence photos for a dispute |
| `GET /disputes/claims` | My claims, both sides |
| `PUT /disputes/claims/{id}/respond` | Answer a claim raised against you |
| `POST /disputes/claims/open/{bookingId}` | Raise a claim (section 4) |
| `GET /disputes/my` | Disputes I am part of (either side) |

## Eco Impact (5)

| Endpoint | What it does |
|---|---|
| `GET /eco/booking/{bookingId}` | Get CO₂ impact for a specific booking |
| `GET /eco/categories` | Get CO₂ savings per item category (public) |
| `GET /eco/leaderboard/cities` | Top cities by CO₂ saved (public) |
| `GET /eco/leaderboard/users` | Top users by CO₂ saved (public) |
| `GET /eco/my-impact` | Get my personal CO₂ impact stats |

## Items (20)

| Endpoint | What it does |
|---|---|
| `GET /items` | Get all items with filters and pagination |
| `POST /items` | Create a new item listing |
| `GET /items/{id}` | Get a single item by ID |
| `PUT /items/{id}` | Update an item listing |
| `DELETE /items/{id}` | Delete an item listing |
| `PUT /items/{id}/availability` | Update item availability and blocked dates |
| `POST /items/{id}/boost` | Boost a listing for 7 days |
| `PUT /items/{id}/delivery-schedule` | Update delivery availability schedule |
| `PUT /items/{id}/pause` | Pause a listing — hides it from public search and feed |
| `POST /items/{id}/photos` | Upload photos for an item (max 5) |
| `DELETE /items/{id}/photos` | Delete a photo from an item |
| `PUT /items/{id}/pickup-schedule` | Update pickup availability schedule |
| `POST /items/{id}/report` | Report a listing |
| `PUT /items/{id}/resume` | Resume a paused listing — makes it visible again |
| `GET /items/boost-config` | Get boost pricing configuration |
| `GET /items/catalog` | The full category tree for the Add Item picker and search filters |
| `GET /items/classify` | Suggest a category from a free-text item title |
| `GET /items/feed` | Get categorized feed — Near Me, Popular, Recent |
| `GET /items/form-config` | Get item listing form configuration |
| `GET /items/my-listings` | Get all listings of the current user |

## Languages (1)

| Endpoint | What it does |
|---|---|
| `GET /languages` | Get supported app languages |

## Legal (5)

| Endpoint | What it does |
|---|---|
| `GET /legal` | The current version of every legal document |
| `GET /legal/{slug}` | Read one document |
| `POST /legal/accept` | Record that this member ticked the box |
| `GET /legal/my-acceptances` | This member's own acceptance history |
| `GET /legal/pending` | What this member still has to accept |

## Notifications (5)

| Endpoint | What it does |
|---|---|
| `GET /notifications` | Get my notifications |
| `DELETE /notifications/{id}` | Delete a notification |
| `PUT /notifications/{id}/read` | Mark a single notification as read |
| `PUT /notifications/read-all` | Mark all notifications as read |
| `POST /users/fcm-token` | Save FCM device token for push notifications |

## Payments (10)

| Endpoint | What it does |
|---|---|
| `POST /payments` | Record a payment against a booking |
| `GET /payments/{id}` | Get payment details |
| `GET /payments/config` | Stripe settings a client needs to initialise checkout |
| `POST /payments/create-intent` | Create a Stripe PaymentIntent for an accepted booking |
| `POST /payments/methods` | Save a payment method |
| `GET /payments/methods` | Get my saved payment methods |
| `DELETE /payments/methods/{id}` | Remove a saved payment method |
| `PUT /payments/methods/{id}/default` | Set a payment method as default |
| `GET /payments/my` | Get my transaction history |
| `POST /payments/setup-card` | Save a card for a booking too far out to hold |

## Payouts (3)

| Endpoint | What it does |
|---|---|
| `GET /users/payout-account` | Where my rental income goes (Stripe Connect status) |
| `POST /users/payout-account/onboarding-link` | Start or resume Stripe payout onboarding |
| `POST /webhooks/stripe` | Stripe webhook (Connect account updates) |

## Reviews (6)

| Endpoint | What it does |
|---|---|
| `POST /reviews` | Submit a review for a completed booking |
| `POST /reviews/{id}/report` | Report a review |
| `GET /reviews/item/{itemId}` | Get all reviews for an item (public) |
| `GET /reviews/my` | Get reviews I have submitted |
| `GET /reviews/pending` | Get completed bookings where I have pending reviews to submit |
| `GET /reviews/user/{userId}` | Get all reviews for a user (public) |

## Users (15)

| Endpoint | What it does |
|---|---|
| `GET /users/{userId}/presence` | Online state and last seen time of a user |
| `POST /users/{userId}/report` | Report a user |
| `POST /users/addresses` | Add a new address |
| `GET /users/addresses` | Get all saved addresses |
| `DELETE /users/addresses/{id}` | Delete a saved address |
| `PUT /users/addresses/{id}/default` | Set an address as default |
| `POST /users/block/{userId}` | Block a user |
| `DELETE /users/block/{userId}` | Unblock a user |
| `GET /users/blocked` | Get my blocked users list |
| `GET /users/identity` | Identity verification status |
| `POST /users/identity-verify` | Upload identity document for verification |
| `POST /users/identity/session` | Start (or resume) an identity check |
| `GET /users/profile` | Get current user profile |
| `PUT /users/profile` | Update current user profile |
| `PUT /users/profile/photo` | Update profile photo |

## Webhooks (1)

| Endpoint | What it does |
|---|---|
| `POST /webhooks/revenuecat` | RevenueCat purchase webhook |
