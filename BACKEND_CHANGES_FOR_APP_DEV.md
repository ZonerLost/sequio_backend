# What the app needs to catch up on — backend changes, Sept–Nov 2026

Written for the Flutter app (`zip_rental`). Audited against the app's own source on 2026-11-11, so
everything below is a **confirmed** gap, not a list of everything the backend can do — things the app
already handles (dispute `myRole`, `evidenceUrlsExpireAt`, chat image messages, `create-intent`,
payout onboarding, the `distance` filter) are deliberately left out.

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
| **Now** | 1 | A live state the app mishandles today |
| **Now** | 2 | One unknown status appears the moment §4 ships |
| High | 3, 4, 5 | Features with no app screens at all — owners and renters cannot reach them |
| Medium | 6 | New notifications, plus a bug that hides all notifications |
| Low | 7, 8, 9 | Built and switched off, or cosmetic |
| Later | 10 | Needs coordination with a backend switch |

---

## 1. Required now: `isPaid` is wrong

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

## 2. Booking statuses — the app knows six of nine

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

The first two are written by a scheduled job (added 2026-11-11), so they appear **without anyone
tapping anything** — a booking you are showing as "Confirmed" will become "Ready for handover" on
its own when the rental starts. Two consequences for the app:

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

## 3. Cancellation — what the renter gets back

Measured from when the rental **starts**, in the **listing's** time zone.

| Cancelled | Renter gets back | Owner keeps |
|---|---|---|
| more than 48h before the start | everything — rental, delivery, service fee, taxes | nothing |
| 24–48h before the start | 50% of the rental, automatically. Service fee is not refundable | 85% of the retained half, and may approve the other 50% |
| less than 24h before the start | nothing | their whole share |

### 3a. Show the conditions **before** booking — `POST /bookings/quote`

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

### 3b. Show the refund **before** cancelling — `GET /bookings/:id/cancellation-quote`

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

### 3c. `PUT /bookings/:id/cancel` — new response block, new legal state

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

## 4. Handover and return — a whole lifecycle with no app screens

**The app calls none of these.** `handover.at` and `returned.at` are what every deadline in the
system is measured from — the inspection window, the deposit release, the owner's payout — and
neither can be recorded from the app today. This is the largest functional gap.

### 4a. `PUT /bookings/:id/handover` — the item changed hands

```json
{ "at": "2026-11-14T14:05:00.000Z", "note": "Met at the back entrance" }
```

Both fields optional (`at` defaults to now, `note` max 500). Moves the booking to **`active`**.

- **Either party may confirm.** Whoever has their phone out at the kerb. Put the button on both the
  renter's and the owner's booking screen; who confirmed is recorded server-side.
- **Allowed from `accepted` or `ready_for_handover`.** Anything else answers 400 naming the status.
- **An unpaid booking warns rather than refuses** — the response still succeeds. Surface the warning;
  don't treat it as an error.

### 4b. `PUT /bookings/:id/return` — the item came back

Same body. Moves the booking to **`returned_awaiting_inspection`** (the status from §2).
Allowed from `active` or `awaiting_return`. Either party again.

### 4c. Backdating, on both

`at` may be **up to 7 days in the past** and never in the future. The confirmation usually happens
after the event — the handover is at the door, the tap is on the bus home.

| | Message |
|---|---|
| future | `The time cannot be in the future` |
| over 7 days ago | `The time cannot be more than 7 days ago — contact support to correct it` |

Give the user a date-time picker bounded to `[now − 7d, now]` rather than letting them hit the 400.

### 4d. `PUT /bookings/:id/return/dispute` — contesting the time

```json
{ "claimedAt": "2026-11-16T18:00:00.000Z", "reason": "It was dropped off the evening before" }
```

`claimedAt` required, not in the future. `reason` required, 3–500 chars.

**This does not change the recorded time.** It stores the disagreement for an administrator and
notifies the other party. Only the party who did **not** record the time may contest, and only once.
Word the screen accordingly — "flag this time for review", not "correct this time".

### 4e. An early return refunds nothing by itself

Recording a return starts the inspection clock. It moves no money. The only thing that does is a
refund request (§5) — build the two together or the return screen will read as if the renter is
owed something automatically.

---

## 5. Refund requests — two new screens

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

### 5a. `POST /bookings/:id/refund-request` — the renter asks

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

### 5b. `GET /bookings/refund-requests` — one list, both sides

```
GET /bookings/refund-requests?status=pending&role=owner&page=1&limit=20
```

`status` = `pending|approved|declined|withdrawn`, `role` = `renter|owner` (omitted = both),
`page` ≥ 1, `limit` 1–50 (default 20). Pagination in the envelope.

**Every row carries `myRole`.** Same pattern the app already uses for disputes — branch the row
widget on it rather than making two calls.

### 5c. `GET /bookings/:id/refund-requests` — history on one booking

Both parties; anyone else 403. Array, newest first, no pagination, no `myRole`.

### 5d. `PUT /bookings/refund-requests/:requestId/decide` — the owner decides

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

### 5e. `PUT /bookings/refund-requests/:requestId/withdraw`

No body. Renter only, pending only. Anything else is **404**
`No pending refund request of yours was found on this booking` — one message for "not yours", "not
found" and "already decided", because those should not be distinguishable. Show it as-is.

### 5f. The request document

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

### 5g. No appeal screen, deliberately

A decline is final. The client's spec gives no escalation path, so the backend has none:
`GET /admin/refund-requests` is read-only and an administrator who overrides uses the existing admin
refund endpoint. **Do not build "appeal" or "escalate"**, and do not word the decline as "this will
be reviewed" — promising a review that does not exist is worse than saying no. "Contact support" is
the honest affordance.

---

## 6. Owner cancellation — owners still cannot cancel

Before November 2026 there was no endpoint at all; an owner whose van broke down had to email
support. There is one now, and **the app does not call it**.

### 6a. `PUT /bookings/:id/owner-cancel` — multipart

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

### 6b. The owner must be told about the strike — before they confirm

Every owner cancellation **counts as a strike by default**. An administrator excuses it afterwards;
nothing guesses at an emergency up front.

| | |
|---|---|
| First in a rolling 90 days | warning |
| Second | final warning |
| Third | **suspended from receiving new bookings for 30 days** |

Put this on the confirmation sheet, before the button, not in a toast afterwards. An owner who
cancels three times without being told what it costs has a legitimate complaint.

### 6c. A suspended owner's listings

A suspension stops **new bookings**; it does not delist anything. The owner keeps full access to
manage, pause and edit. `ownerSuspendedUntil` on the user is a date read at booking time, so it
lapses on its own.

The renter's error says only that the item is not accepting bookings — **do not surface the reason**.
That an owner has been suspended for repeated cancellations is a disclosure about a third party.

---

## 7. Notifications — five new types, and a bug hiding all of them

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

> ### These will not arrive live until a client-side bug is fixed
>
> **There is no `notification` socket event.** Notifications arrive as `conversation_updated` with
> `type: "notification"`. The app listens for `notification`, which never fires — so every
> notification type, not just these four, only appears on the next REST fetch. It matters more now,
> because an owner with a refund decision waiting is the first notification worth money.

---

## 8. Date of birth — the 18+ requirement

Built and **switched off**. Nothing is refused today. What you build is what lets the backend turn
it on.

### 8a. `compliance.age`, on `GET` and `PUT /users/profile`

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

### 8b. Sending it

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

### 8c. Where the gate bites when it is on

`POST /bookings` and `POST /items` answer **403**:

- `You must be at least 18 to rent or list an item. Add your date of birth to your profile to continue.`
  → route to the profile prompt.
- `You must be at least 18 to use Atussa.` → no prompt; there is nothing they can do.

**Signing in is never gated**, and neither is **editing an existing listing** — an owner who may no
longer list must still manage listings renters have already booked. Don't add a client-side block to
either.

---

## 9. Owner GST/QST declaration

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

## 10. Two smaller gaps, and one pointer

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
  [`CATALOG_FOR_APP_DEV.md`](CATALOG_FOR_APP_DEV.md), not repeated here.

---

## 11. Plan for these, don't build them yet

Three backend switches are built and off. Each needs the app ready **before** it flips.

| Switch | What the app needs first |
|---|---|
| `STRIPE_CHARGE_MODEL=platform` — owners paid at the end of the rental instead of at capture | `paid_out` treated as paid. **Covered by §1.** |
| `PRICING_MODEL=2026-11` — a 15% markup replaces the 3%/$3.99 fee | The renter sees **one number plus the tax line**: no base price, no markup, no commission, no itemised fee, no "?" explainer. Drive it off `showRenterBreakdown: false` and the empty `atussaFeeExplainer` from `GET /payments/config` — don't hardcode. Backend and app must ship together. |
| `AGE_VERIFICATION=new_accounts` | A date-of-birth field at sign-up (§8b). |

---

## Checklist

**Required now**

- [ ] Fix `isPaid` — invert to the not-paid set (§1)
- [ ] Add the four missing `BookingPaymentStatuses` values
- [ ] Add `returned_awaiting_inspection` to `BookingStatuses`, and a fall-through default for unknown statuses (§2)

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

- [ ] Fix the socket listener: `conversation_updated` / `type: "notification"`
- [ ] Five new types, deep-linking on `requestId`, and `return_photo_reminder` into the camera

**Profile**

- [ ] DOB prompt on `compliance.age.needsDateOfBirth`; Book/List blocked on `blocked`
- [ ] Picker capped at `today − 18 years`
- [ ] Owner GST/QST form, `verifiedAt` read-only

**Smaller**

- [ ] Refetch booking photos on `photoUrlsExpireAt`

---

Field-level reference is in `/api-docs.json`. The reasoning behind each policy is in `CLAUDE.md` —
*The booking lifecycle*, *Cancelling*, *Refund requests*, *Owner cancellation* and *Compliance*.
