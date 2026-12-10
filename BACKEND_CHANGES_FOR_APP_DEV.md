# What the app needs to catch up on — backend changes, Sept–Nov 2026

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

## 7. Notifications — five new types, now arriving translated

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

### 7a. Notifications now arrive translated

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

## 12. French — 393 strings are already in your repo

The client supplied *Atussa French UI Translations* on 2026-11-17: 20 pages, 394 string pairs, for
Canadian French (fr-CA). It is almost entirely an app deliverable, and the app had **no
localization at all** — `flutter_localizations` was declared in `pubspec.yaml` and nothing used it.

### 12a. What is already committed (`0fd1488` on `main`)

| File | What it is |
|---|---|
| `lib/l10n/app_en.arb` | 393 keys, the English from their document, each described with its source section |
| `lib/l10n/app_fr.arb` | the same 393 keys in fr-CA |
| `lib/l10n/app_localizations*.dart` | generated — 390 getters and 3 methods |
| `l10n.yaml` | points `flutter gen-l10n` at them |
| `pubspec.yaml` | `generate: true` under `flutter:` |

`flutter gen-l10n` has been run against your current `main` and succeeds.

### 12b. Keys are namespaced by screen, and that is not cosmetic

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

### 12c. What is yours to do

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

### 12d. Three statuses have no French yet

Their section 19 translates six booking statuses. The three added in November are not in their
document, so a French user will see an English status on an otherwise French screen until the
client supplies them: `ready_for_handover`, `awaiting_return`, `returned_awaiting_inspection`. It is
on the list that has gone back to them; use the English label meanwhile rather than inventing one.

### 12e. Section 24 is a content problem, not a translation one

Their note, verbatim: the Help & Support screen holds unrelated credit FAQs, and the Privacy Policy
screen shows content for a **different app (ZIP)**. *"Do not translate, retain, or publish those
materials."* Confirmed still in `lib` — strings like `"Add to Dispute Letter"` and `"Access or
request a copy of your data."` Those screens need Atussa's own content, which the client is
supplying separately, not a French version of what is there.

---

## 13. Live since 5 December — three rules from the November brief

All three are **deployed**. Two of them change responses you are already reading, so this section
is ahead of sections 3 to 9 in priority despite its number.

### 13a. A listing's exact address is now hidden &nbsp;— *response shape change*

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

### 13b. Contact details are blocked in listings and messages &nbsp;— *new 422*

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

### 13c. Report buttons on listings, messages and reviews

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

## 14. Live since 7 December — search order, listing rules, enforcement

### 14a. Search results come back in a different order &nbsp;— *behaviour change*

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

### 14b. Two new rules when creating or editing a listing &nbsp;— *new 422s*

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

### 14c. Ratings are real now

Every user and item rating had been `0` since launch — a string-vs-ObjectId bug in the aggregation
meant the average was computed over nothing and the zero was stored. Fixed and backfilled on
7 December: 6 users and 3 items now carry their actual ratings.

**If any screen hides a rating when it is 0, or treats 0 as "unrated", check it.** Those zeros
were wrong and are now real numbers. `averageRating` and `totalReviews` are the fields.

### 14d. For the admin panel, not the app

`PUT /admin/users/:id/ban` now **requires** `reason` and `note` (minimum 10 characters), and so do
unban and the two new payout endpoints. The existing ban button will 400 until it sends them. Full
list in Swagger: `/admin/users/{id}/ban`, `/unban`, `/freeze-payouts`, `/unfreeze-payouts`,
`/actions`.

---

## 15. Accounts, legal and identity — new screens, nothing enforced yet

Section 6 of the brief. **Everything here is switched off**, so nothing you ship will refuse
anybody — but the backend already tells you what to ask for, and collecting it now is what makes
turning the switches on later a non-event rather than an outage.

### 15a. `compliance` on the profile has three blocks now, not one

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

### 15b. Province is now a real field, not free text

The backend normalises `"Québec"`, `"quebec"`, `"QC"` to `QC`, and treats a **country** as having
said nothing — twelve accounts currently have `province: "Canada"`, which is why. Send a province,
not a country. `compliance.residency.province` comes back normalised.

### 15c. Legal documents — new endpoints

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

### 15d. Identity verification — two endpoints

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

## 16. The client answered everything on 9 December — three things are now your critical path

Section 15 told you these screens were worth adding. They are now **required**, and three of them
block the client from turning on rules they have already decided to turn on.

### 16a. "tu", not "vous" — all 393 app strings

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

### 16b. Four rules are switched ON at the point of renting or listing — and you are the blocker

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

### 16c. Instant bookings now confirm themselves

`bookingType: "instant"` was advertised to you since launch and **never honoured** — every booking
came back `pending`. The client has confirmed instant should mean instant, and it now does.

- `POST /bookings` on an instant listing returns **`status: "accepted"`** with `acceptedAt` set.
  Not `pending`. If your UI shows "waiting for the owner" on the create response, it will be wrong.
- The **renter** gets the booking-accepted notification.
- The **owner** gets a new one, `instant_booking_owner` — "your item has been booked". Do not show
  Accept and Decline for it; there is nothing to decide.
- A manual listing is unchanged: still `pending`, still waiting.

### 16d. One smaller change

`POST /bookings/quote` accepts an optional **`itemId`**. Send it. Without it the quote cannot read
that listing's own delivery fee and falls back to the flat $10, while the booking itself charges the
owner's figure — so the renter would be shown one price and charged another. Nothing differs today
(the only two listings with a fee both say $10), which is exactly why it is worth fixing now.

---

## 17. The money switches are LIVE as of 9 December — two things will break if you ignore them

The client confirmed the November pricing and that the owner is paid at the end of the rental. Both
switches are thrown in production. Neither needed new code, which is exactly why they can catch you
out: nothing in the API shape changed, only the numbers and one newly reachable status.

### 17a. `paymentStatus` can now be `paid_out` — stop testing `=== "paid"`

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

### 17b. The renter must now see ONE number, not a breakdown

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

### 17c. Owner-facing earnings

`ownerEarningsFor()` drives the "You earn $X/day" line on the Add Item screen, and the owner's share
is now a clean **85%** with no tax deducted — $85.00 on a $100/day listing, where it was $82.75. If
that figure is computed in the app rather than read from the API, it is now wrong.

### 17d. What has NOT changed

- **A booking already agreed keeps its old price.** The breakdown is stored on the booking and never
  recomputed, so a rental from last month still refunds on last month's numbers. Do not recalculate
  a stored price client-side.
- Every endpoint, field name and status string is otherwise identical.

---

## 18. When the renter is charged has changed — three windows, and one needs a screen from you

Section 0 replaced "charge at booking" with three windows. Two are **live**. The third is built on
the backend and waiting on you.

| Booking made | What happens | Your side |
|---|---|---|
| under 48h before the start | charged immediately | nothing changes |
| 48h to 7 days | card **held** now, charged 48h before the rental | show the right sentence |
| more than 7 days | card **saved** now, charged 48h before the rental | **needs a new screen** |

### 18a. `POST /payments/create-intent` now tells you which window it is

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

### 18b. The saved-card window needs a screen — `POST /payments/setup-card`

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

### 18c. `POST /payments/methods` does not do what its name suggests

It stores `last4`, `brand` and an expiry **that you send**, with no Stripe involvement at all. Those
rows are labels: nothing verifies them and nothing can charge them. If you have been treating them
as saved cards, they are not.

A real saved card comes only from the `setup-card` flow above. `GET /payments/methods` returns both
kinds; the chargeable ones are the ones with a `stripePaymentMethodId`.

### 18d. A declined charge gives the renter 24 hours

If the card fails 48 hours before the rental — expired, replaced, or the bank wants authentication
nobody can give it — the renter gets a `payment_failed` notification and **24 hours** to fix it.
After that the booking is cancelled automatically, the hold is released, and it does **not** count
against the owner.

So a booking can now move to `cancelled` with `paymentStatus: "failed"` without anybody touching it.
If your UI assumes a cancellation was somebody's decision, that assumption is now wrong.

---

## 19. Deposits and late returns are live — new fields on every booking read

Sections 2 and 3. All of this is deployed. None of it needs a new screen from you **except** where
marked, but several existing screens will now show wrong information if they ignore it.

### 19a. `deposit` on every booking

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

### 19b. Paying now saves the card, and the renter is told by Stripe

When a listing has a deposit, `POST /payments/create-intent` adds `setup_future_usage` so the card is
saved — the deposit is held against it once the booking is paid. Stripe shows the mandate text in its
own payment sheet, so you do not have to write that copy, but do not be surprised by it appearing.

### 19c. Late returns — a ladder, not a flat fee

| How late | Charged |
|---|---|
| under 1 hour | nothing |
| 1 to 5 hours | half a day |
| 5 hours onward | one day, plus another per further 24 hours |

At **exactly five hours it is a whole day**, so the charge doubles across that line. If you show an
estimate anywhere, use that shape.

### 19d. "Item not returned" — `POST /bookings/{id}/not-returned`

**Owner only, and only an hour after the rental was due back.** Needs a button on the owner's booking
screen once the rental is overdue.

- It takes an optional `{ description }` and returns `{ disputeId, escalatesAt, hoursLate }`.
- It opens a **Dispute** with reason `item_not_returned` — so it shows up in the existing disputes
  UI. Nothing new to build there.
- It blocks nobody and charges nothing. 24 hours later the renter is blocked from renting and the
  deposit is settled automatically.

### 19e. A renter can now be blocked from renting — handle the 403

`POST /bookings` returns **403** with a message naming the reason when the renter has an unreturned
item. Show that message rather than a generic error: it is what prompts them to return the item.

This is **not** a ban. `isBanned` is unchanged and still means a closed account. This is
`rentingBlockedSince`, it is reversible, and it is lifted by an administrator when the item turns up.

### 19f. Bookings can now cancel themselves — twice over

Two paths end a booking with nobody pressing anything:

- **Payment failed** (§18d) — `status: "cancelled"`, `paymentStatus: "failed"`
- **Owner suspended** (§7.2, already live)

If your UI assumes a cancellation was somebody's decision, that assumption is wrong. Read
`cancelReason` — it is prefixed `[payment failed]` or `[owner suspended]`.

---

## 20. Two more things live: extensions, and the inspection reminders

### 20a. "Request an extension" — a new screen each side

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

### 20b. Inspection reminders — nothing to build, but expect the notifications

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

## 21. Claims are live — and they are Disputes, so most of your screen already exists

Section 4. A claim **is** a dispute: it shows in `GET /disputes/my`, takes evidence through the
existing `POST /disputes/{id}/evidence`, and renders in whatever dispute UI you already have. What
is new is one field and five routes.

### 21a. The new field: `claimStage`

`at_pickup`, `during_rental` or `after_return` — or **absent**, which is every dispute raised before
this shipped. Absent means "an ordinary dispute", not a claim, so do not default it to anything.

| Stage | Who raises it | Window |
|---|---|---|
| `at_pickup` | renter | 24h after handover |
| `during_rental` | renter | handover recorded, item not back |
| `after_return` | owner | 24h after the return |

### 21b. The routes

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

### 21c. Show `suggestedRemedy`, but never as a promise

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

### 21d. `amountClaimedCents` on a damage claim

Required for `after_return`, in **cents**, and **capped by the deposit held**. Asking above the cap
is a 400 with the cap in the message, not a silent reduction — show that message. The deposit figure
is already on the booking as `deposit.amountCents` (§19a), so you can cap the input before sending.

### 21e. One claim per stage, per person

A 409 means they have already claimed at this stage. It does **not** mean they cannot claim at
another: a renter whose pickup complaint was settled can still claim when the item breaks. Do not
disable the button on the strength of one existing claim.

### 21f. Notifications

Three new ones, all typed with existing values (`dispute_opened`, `dispute_resolved`), so your
existing handling works. `claim_opened` carries the 48-hour reply deadline in its body, already
formatted in the recipient's language.

---

## Checklist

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
