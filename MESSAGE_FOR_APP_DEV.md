# Backend handoff — everything the app needs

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
**`BACKEND_CHANGES_FOR_APP_DEV.md`** (§1–§21); this file is the complete working list.

---

# Section A — the 33 endpoints to wire up

Ordered by what hurts most if it stays unwired.

## A1. Breaks a live flow — do these first

### Handover and return (4)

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

### Condition photos (2)

| | |
|---|---|
| `POST /bookings/{id}/pre-photos` | multipart, field `photos`, max 5 |
| `POST /bookings/{id}/post-photos` | multipart, field `photos`, max 5 |

These are the evidence that settles who pays for a scratch. **The URLs come back signed and expire
in 1 hour** — read `photoUrlsExpireAt` and re-fetch the booking rather than caching the URL. Do not
store a signed URL anywhere.

### Refund requests (5)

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

### Owner cancellation (1)

| | |
|---|---|
| `PUT /bookings/{id}/owner-cancel` | multipart: `reason`, `explanation`, `evidence` files |

Owners had **no way to cancel at all** before this. Allowed only from `accepted` or
`ready_for_handover`. `explanation` is required in every case, not just "other" — a bare category is
not something an administrator can review weeks later.

**First cancellation is a warning, second within 90 days a final warning, third a suspension.** Show
the owner where they stand before they confirm.

## A2. Section 4 claims — new, three screens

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

## A3. Extensions — new, one screen each side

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

## A4. Item not returned — new, one button

| | |
|---|---|
| `POST /bookings/{id}/not-returned` | `{ description? }` — **owner only**, from 1h overdue |

Returns `{ disputeId, escalatesAt, hoursLate }`. It opens a Dispute, so the existing disputes UI
shows it. It blocks nobody and charges nothing: **24 hours later** the renter is blocked from renting
and the deposit is settled automatically.

## A5. Legal documents — 5 endpoints, and they gate everything later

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

## A6. Identity verification — 2 endpoints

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

## A7. The catalogue — 2 endpoints the Add Item screen needs

| | |
|---|---|
| `GET /items/catalog` | 12 categories, 88 subcategories, 31 item types, with French names |
| `GET /items/classify?title=…` | suggests a category from a free-text title |

- **Never use a translated label as an identifier** — everything references a `slug`.
- `classify` returns `ambiguous: true` when the top two candidates are close. **Show the choices
  instead of pre-selecting one** — a brand alone (e.g. "Kärcher") can mean three different item
  types and must never auto-select.
- A declared `prohibited` or `under_review` item type is refused with **422** and a policy note.

## A8. Saved cards — 1 endpoint, currently inert

| | |
|---|---|
| `POST /payments/setup-card` | `{ bookingId }` → a SetupIntent client secret |

For bookings **more than 7 days out**: save the card, charge 48h before the rental. The backend is
ready and **stays switched off until the app can confirm a SetupIntent** — this endpoint is the only
thing blocking it.

> **Correction worth noting:** `POST /payments/methods` rows are *labels*, not chargeable cards. If
> you have been treating them as saved cards, they aren't. Only a SetupIntent produces something
> chargeable.

## A9. Report buttons — 3 endpoints

| | |
|---|---|
| `POST /items/{id}/report` | `{ reason, description? }` |
| `POST /reviews/{id}/report` | `{ reason, description? }` |
| `POST /chats/{id}/messages/{msgId}/report` | `{ reason, description? }` |

The client asked for these explicitly as a backstop to the text filter: *"people will find ways
around the filter"*. One report per reporter per target (409 on a second), but two different messages
from the same person are two reports.

---

# Section B — changes with no new endpoint, that break the app today

These need no new call. They break what you already have.

## B1. `paymentStatus` — four values mean "paid"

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

## B2. The renter sees one number, not a breakdown

Read **`showRenterBreakdown`** from `GET /payments/config`. Do not hardcode it. Under the live
pricing model it is `false`: the renter sees one total plus the tax line — no base price, no markup,
no commission, no itemised fee, and `atussaFeeExplainer` comes back empty.

The full breakdown stays in the response and stays visible to **owners**. Only the renter-facing
view changes.

## B3. Bookings can now cancel themselves — twice over

Two paths end a booking with nobody pressing anything:

- a **failed card capture** → `status: cancelled`, `paymentStatus: failed`
- an **owner suspension** → every future booking of theirs, refunded in full

If your UI assumes a cancellation was somebody's decision, that assumption is now wrong. Read
**`cancelReason`** — it is prefixed `[payment failed]` or `[owner suspended]`.

## B4. A renter can be blocked from renting — handle the 403

`POST /bookings` returns **403** with a message naming the reason when the renter has an unreturned
item. **Show that message**, not a generic error — it is what prompts them to return the item.

This is **not** a ban. `isBanned` is unchanged and still means a closed account.

## B5. The Add Item screen needs a deposit field

Only **3 of 37** listings have one. `ownerSetAmount: false` means *the owner was never asked* — it
does **not** mean "no deposit". Treat it as a prompt.

## B6. `holdWindowWarning` goes beside Accept, on a pending booking

The client's rule is to warn the owner **before** he accepts a rental too long for a single deposit
hold to cover. It is `null` once accepted, so a UI that shows it on any booking state shows nothing
where it matters.

## B7. French is "tu", not "vous" — all 393 strings

Not a find-and-replace:

- `votre` → `ton` / `ta` / `tes` **by the gender of the noun**: `ton objet`, **`ta` réservation**,
  `tes` annonces. A bulk replace writes "ton demande", wrong in a way an English reader cannot see.
- The `-ez` imperatives carry no "vous" to search for: `Prenez`→`Prends`, `Laissez`→`Laisse`,
  `Communiquez`→`Communique`.

The backend's own notification strings are already converted.

## B8. Sort order changed

`GET /items` now defaults to `sortBy=relevance`, not `createdAt`. A boosted listing is a **lift
inside the score**, not the top of every page, and carries `featured: true` so you render the label
yourself. `sortBy=distance` is the one order that does not favour boosts.

---

# Section C — new fields on responses you already read

## On every booking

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

## On a dispute / claim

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

## On an item

`taxonomy: { category, subcategory, itemType, source }` (all nullable), `usageNotes`,
`depositAmount`, `isPaused`, `featured`, `distanceKm`, and the masked-location fields above.

`quantity` is capped at 1 — sending 3 gets a 400 explaining why.

## On the user profile

`GET /users/profile` carries `compliance.age` and `compliance.residency`, each with
`needsDateOfBirth` / `needsProvince` (= *ask*) and `blocked` (= *refuse*). **Both prompt at every
setting, including while enforcement is off**, which is how you build the flow before anything is
refused. Also `rentingBlockedSince` and `language`.

---

# Section D — the compliance rules, and why they are off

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

# Section E — things that will surprise you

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

# Checklist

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
