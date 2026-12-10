# Backend handoff — what the app needs to pick up

All backend work is finished and live on both origins. **187 routes, all documented** — the Swagger
spec at `/api-docs.json` is current, and `postman/Atussa-API.postman_collection.json` is generated
from that same spec, so the two cannot disagree.

Full detail is in **`BACKEND_CHANGES_FOR_APP_DEV.md`**. This file is the cover note: what to do
first, and why.

---

## Read in this order

### 1. §17 — this breaks your app today

Two things are already live and your current code gets them wrong.

**`paymentStatus` can now be `paid_out`.** Search for every `== "paid"` and fix it. Until you do,
the app offers *Pay Now* on a rental that has already been settled.

```dart
// wrong now
bool get isPaid => paymentStatus == "paid";

// right - four states all mean "the renter has paid"
bool get isPaid => const [
  "paid",
  "payout_pending",     // the rental ended, the owner's transfer is queued
  "payout_initiated",   // the transfer is in flight
  "paid_out",           // the owner has been paid
].contains(paymentStatus);

// and separately: a partial refund still means they paid
bool get hasPaid => isPaid || paymentStatus == "partially_refunded";
```

`payout_pending` and `payout_initiated` are the two that are easy to miss — they appear in the
minutes between a rental ending and the owner's transfer going out, which is exactly when a renter
is likely to open the booking. This list is `PAID_PAYMENT_STATUSES` in the backend; treat it as the
source of truth rather than the one above if they ever diverge.

**The renter must see one total plus tax, not a breakdown.** Read `showRenterBreakdown` from
`GET /payments/config` — don't hardcode it. Under the live pricing model the renter sees one number;
the full breakdown stays visible to owners and admins.

### 2. §19 — deposits and late returns, live now

Mostly new fields on booking reads, but two need UI:

- **A deposit field on the Add Item screen.** Only 3 of 37 listings have one and the backend cannot
  invent it. `ownerSetAmount: false` means *ask* — it does not mean "no deposit".
- **An "item not returned" button** on the owner's overdue booking screen.

Also: `POST /bookings` can now return **403** when the renter has an unreturned item. Show the
message rather than a generic error — it is what prompts them to return it.

`holdWindowWarning` belongs beside **Accept on a pending booking**, not after. It is null once
accepted, because a warning about a decision nobody can take back is noise.

### 3. §21 — claims (new)

A claim **is** a dispute, so it already appears in `GET /disputes/my` and takes evidence through the
existing `POST /disputes/{id}/evidence`. Your dispute screen mostly works already.

What's new is one field and three member routes:

| | |
|---|---|
| `POST /disputes/claims/open/{bookingId}` | `{ stage, reason, description, amountClaimedCents? }` |
| `GET /disputes/claims` | tagged `myRole` + `responseOverdue` |
| `PUT /disputes/claims/{id}/respond` | `{ text }` — one reply |

**Drive the reason picker off `stage`** — a mismatch is a 400:

- `at_pickup` → `not_handed_over`, `item_not_as_described`
- `during_rental` → `stopped_working`, `item_not_as_described`
- `after_return` → `item_damaged`, `item_not_returned`, `late_return`

**`suggestedRemedy` is what the renter is asking for, never what they are getting.** Nothing is
refunded on a claim alone — an administrator decides. Label it accordingly, and hide it when
`apportionable` is false.

`claimStage` **absent** means an ordinary dispute, not a claim. Don't default it.

### 4. §20 — extensions (new)

Needs a screen each side. The request carries two different figures:

- **`extraCostCents`** — what the renter pays → show to the renter
- **`ownerEarningsCents`** — what the owner gets → show to the owner

Showing an owner the renter's total invites them to think that is their share.

Days are **calendar days** — asking for two more adds two. If you preview this client-side, don't
divide milliseconds and ceil; that reads as three.

### 5. §18 — needs a new screen, currently switched off

Bookings more than 7 days out should save the card rather than being charged at booking. The backend
is ready (`POST /payments/setup-card`) and **stays off until the app can confirm a SetupIntent**.

One correction while you're there: `POST /payments/methods` rows are **labels, not chargeable
cards**. If you have been treating them as saved cards, they aren't.

### 6. §16 — French is "tu", not "vous" (all 393 strings)

Not a find-and-replace:

- `votre` becomes `ton` / `ta` / `tes` by the gender of the noun — `ton objet`, **`ta` réservation**,
  `tes` annonces. A bulk replace writes "ton demande", which is wrong in a way an English reader
  cannot see.
- The `-ez` imperatives carry no "vous" to search for: `Prenez` → `Prends`, `Laissez` → `Laisse`,
  `Communiquez` → `Communique`.

The backend's own notification strings are already converted.

---

## The four compliance rules — blocked on you, then on the client

18+, terms acceptance, Quebec-only and the ID check are all **decided and switched off**. They stay
off until the app can collect the data, because turning them on now locks everybody out:

| | |
|---|---|
| members with a date of birth | **0 of 57** |
| province that normalises to `QC` | **1 of 57** |
| identity verified | **0** |
| legal documents published | **0** — the client's gap, not yours |

*Counts re-checked against production on 10 December 2026. The platform is growing — it was 39 members and 28 listings on 9 December — but the three zeros have not moved.*

So the order is fixed: **you ship the collection screens → the client publishes the legal documents
→ then the switches flip.** All four prompt through `GET /users/profile` at every setting, so you can
build and test the whole flow before anything is refused.

What's needed: a date-of-birth field, a province field (the app currently sends `"Canada"`), a terms
checkbox, and the identity flow (`GET /users/identity`, `POST /users/identity/session` — Stripe's
hosted page does the work; the webhook completes it, **not** the return URL).

---

## Two things that will surprise you if nobody says so

**Bookings can now cancel themselves, twice over** — a failed capture (§18d) and an owner suspension
(§7.2). If your UI assumes a cancellation was somebody's decision, that assumption is wrong now.
Read `cancelReason`; it is prefixed `[payment failed]` or `[owner suspended]`.

**Sockets must use long-polling.** App Runner refuses WebSocket upgrades. The socket host is
`d2gl4lhyqlw2e6.cloudfront.net`, which does accept them — REST stays on App Runner. Both accept the
same token.

---

## Checklist

- [ ] §17 — fix every `== "paid"`; read `showRenterBreakdown` from the API
- [ ] §19 — deposit field on Add Item; not-returned button; handle the 403; `holdWindowWarning` beside Accept
- [ ] §21 — reason picker driven by stage; `suggestedRemedy` labelled as the ask; absent `claimStage` is not a claim
- [ ] §20 — extension request + accept/decline, showing the right figure to each side
- [ ] §18 — SetupIntent screen (unblocks the saved-card window)
- [ ] §16 — "tu" across all 393 strings
- [ ] Compliance — date of birth, province, terms tick, identity flow
- [ ] Stop assuming a cancellation was a decision

Ask me about any of it — happy to walk through the fields or the error codes.
