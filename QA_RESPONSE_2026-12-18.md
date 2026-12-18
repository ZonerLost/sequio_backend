# Response to your QA findings of 2026-12-17

**Thank you — that was an unusually good report.** Reproducible `curl` for every claim, your own
client bugs separated from ours, and a "verified working" list that was as useful as the findings.
Three of your 🔴s were real and two of them were worse than you could see from outside.

**15 of 16 are fixed and live** on `f3473eb` (both origins). #13 did not reproduce — detail below.
**#3 is the only one left** and it needs a decision from us about infrastructure, not a code change.

---

## Do these first — they change what your app must send or handle

### 1. Remove your `requires_capture` workaround (#1)

You treat `400 "Stripe payment has not succeeded yet"` as success. **That 400 no longer happens.**
`POST /payments` now accepts a held card as what it is — a successful authorization — and records it.

Leaving the workaround in place is harmless today but it will swallow a *real* failure later.

### 2. Handle `paymentStatus: "authorized"` (#1, #14)

New value on **both** the booking and the payment row:

```
unpaid · authorized · paid · failed · payout_pending · payout_initiated · paid_out ·
partially_refunded · refunded
```

`authorized` means **the card is held, no money has moved.** It is deliberately not `paid`: an owner
is not paid out against it, and an uncaptured hold is *cancelled*, not refunded.

So your Pay Now logic becomes:

```dart
// "the renter still owes money"
bool get needsPayment => paymentStatus == "unpaid" || paymentStatus == "failed";

// "the renter has done their part" — a hold counts
bool get isSettled => const [
  "authorized", "paid", "payout_pending", "payout_initiated", "paid_out", "partially_refunded",
].contains(paymentStatus);
```

This is what lets you stop remembering holds in session memory and stop hiding Pay Now by guesswork.

### 3. `create-intent` now tells you about an existing hold (#1, #5)

Both the fresh and the reused response come from one builder, so the three fields no longer vanish
on a repeat call. Two additions:

```jsonc
{
  "chargeWindow": "deferred",      // or "immediate"
  "capturesAt": "2027-01-09T...",
  "authorizationOnly": true,
  "alreadyAuthorized": true,       // NEW — the renter has already confirmed; do not open the sheet
  "fellBackToImmediate": false,    // NEW — see below
  "fallbackReason": null
}
```

**`alreadyAuthorized: true` means the hold is live.** Show "payment authorized" rather than the
payment sheet — and the second hold you were able to start on the same booking is now impossible,
because a `requires_capture` intent is returned instead of being replaced.

> One correction to your #5 note: on a reused intent the window is read **off the intent**, not
> recomputed. By the time somebody reopens the sheet the rental may be inside 48 hours, and
> recomputing would call a live hold `immediate` and tell the renter they are about to be charged
> when a hold already exists.

### 4. `fellBackToImmediate` answers your #6

You were right to query it, and the behaviour was intended — we just never told you.

`save_card` means "save the card, charge later" and today charges at booking time, because a
SetupIntent needs a screen you have not built. The field says so explicitly:

- **`fellBackToImmediate: true`** → show "you will be charged now", whatever `chargeWindow` says.
- `fallbackReason` carries the sentence, so you do not have to encode the reason.

Build the SetupIntent screen (`POST /payments/setup-card`) and this flips to a genuine
save-now-charge-later.

### 5. `POST /payments` is idempotent now (#4)

Same `paymentIntentId` already recorded → **200 with the existing payment.** You can drop the 409
special case and show the success screen.

A **different** intent against an already-paid booking is still a 409 — that one is a second charge,
not a retry.

### 6. A second refund request works after a partial one (#12)

`partially_refunded` now counts as paid. The "the most you can ask for is $X" message you saw in the
cap logic will finally appear instead of "This booking has not been paid for".

---

## New endpoints and fields you asked for

### `POST /auth/apple` (#15)

Returns the **same payload as `/auth/google`** — access token, refresh token, sanitised user — so one
screen drives both.

```jsonc
POST /auth/apple
{
  "identityToken": "...",       // required
  "authorizationCode": "...",   // accepted, not yet used
  "firstName": "Ada",           // optional — see below
  "lastName": "Lovelace",
  "language": "en"
}
```

Three things specific to Apple that the implementation handles, so you do not have to:

- **The name arrives once.** Apple sends it on the first authorization only, and not inside the
  token. A returning user's request carries none — that is fine, send what you have. An existing
  account is never overwritten with "User".
- **A private relay address is accepted** (`…@privaterelay.appleid.com`). It is stored and used like
  any other address.
- **Every verification failure answers the same 401.** Wrong audience, bad signature, expired — all
  "Invalid Apple token". The reason is in our logs; it is deliberately not in the response.

**Two things we need from you before it works:**

1. **Confirm the bundle id.** You wrote `com.atussapp.app`. It must match your Xcode target exactly,
   because the audience check is what stops a token Apple signed for a *different* app being accepted
   here. **If it is wrong, every sign-in fails with that generic 401 and nothing says why.**
2. Until it is configured, the route is live and refuses every token — on purpose. There is no
   default, because a guessed audience would accept exactly the tokens the check exists to reject.

**Biometric login:** your local approach (Keychain/Keystore + `POST /auth/login`) is sound and needs
nothing from us. The device-bound `/auth/biometric/*` idea is a real improvement and we have not
built it — say if you want it and we will scope it.

### Per-message item and booking context (#8)

You can stop prefixing the text with `__ZIP_ITEM_REF__`.

```jsonc
POST /chats/:id/messages          { "content": "Is the drill free?", "itemId": "...", "bookingId": "..." }
POST /chats/:id/messages/image    { "caption": "...", "itemId": "..." }   // multipart
```

Both optional, both stored on the message, and both **populated on read** exactly like the
conversation's `item`:

```jsonc
{ "content": "Is the drill free?", "item": { "_id": "...", "title": "QA Cordless Drill", "photos": [...] } }
```

`content` stays clean, so the admin panel and any other reader show the message rather than the
markup. Keep decoding the old marker for existing messages; new ones do not need it.

Deliberately **not** validated against your relationship to the item — a message is a person talking,
and refusing one because the listing was since deleted would lose the conversation to protect a label.

---

## Fixed, nothing needed from you

| | |
|---|---|
| **#2** | `complete` now requires a handover and payment, and drops `accepted`. `handover` refuses a rental that has not nearly started (one day's grace). `return` requires a recorded handover. Your reproduction — complete an unpaid booking four days early — answers 400. |
| **#7** | A new listing opens **09:00–18:00, seven days**, on both the pickup *and* delivery schedules. You no longer have to enable days by hand. Your existing listings are untouched. |
| **#9** | A dispute **you cancelled** no longer bars a new one. An administrator's decision still does — re-litigating a ruling through a new dispute is what the review exists to prevent. |
| **#10** | An unconfirmed `pending` payment disappears from `GET /payments/my` after 24 hours. One inside 24 hours still shows (the renter may be mid-checkout), and `authorized` never disappears. |
| **#11** | Outbound email says **Atussa**, not "Zonerlost" — including the verification email. *The Stripe account display name is a dashboard setting and is with the client.* |
| **#16** | Documented: `totalDays` is **end-exclusive** (11 Jan → 12 Jan = 1). A **same-day booking is refused**, not billed as zero — the validator requires `endDate > startDate`, so zero days is unreachable. Your reading of the rule was right. |

---

## #13 — we could not reproduce it

`GET /chats/unread-count` and `GET /chats` **already use the same filter**
(`archivedBy: { $ne: userId }`), the stored entries are correctly typed, and production is
self-consistent — the one archived conversation carrying unread messages is hidden from *both*.

Your own note says the symptom is gone on your side since you started summing the visible list, so we
have left it alone rather than change working code against a symptom neither of us can now produce.
**If you see it again, send the conversation id** and we will look at that row directly.

---

## #3 — the socket split, and why it is still open

You were right, your reproduction was conclusive, and our own notes had warned about exactly this
shape: *"with two instances a message emitted on one would never reach a socket on the other."* Then
sockets went to CloudFront/ECS while REST stayed on App Runner, which is that configuration.

It affects **every** socket emit from a REST handler — not just `new_message`, but
`messages_delivered`, `messages_read`, `message_deleted`, `presence_update` and the
notification-via-`conversation_updated` variant.

Two fixes, and it is a cost and infrastructure decision rather than a code one:

| | |
|---|---|
| **Redis adapter** | `@socket.io/redis-adapter` + a Redis endpoint. A new dependency, so a full image build rather than our usual append deploy, plus a running bill. |
| **Move REST to ECS** | One process does both. No new dependency, no new bill — but your REST base URL changes. |

**Keep your polling fallback for now.** We will tell you the moment this ships so you can switch it
off with your build flag. Thank you for keeping it in — it is the reason this was a latency problem
rather than an outage.

> Your note about the server closing a `transport=polling` WebSocket upgrade with 1005: understood,
> and pinning `transports: ['websocket']` is the right fix on your side. We have not changed the
> server's handling, since nothing now needs it.

---

## Your QA data is still on production

Including **"QA Cordless Drill"**, which is publicly visible in the feed. Our fixture sweeper will
not catch it — those are real-looking accounts, not reserved test addresses. Tell us if you want them
removed, or remove them yourselves; either is fine, but a listing a real member can book is worth
clearing soon.

---

## Everything in one place

`APP_DEV_HANDBOOK.md` in the backend repo is the full reference — every endpoint, every field, the
socket contract, the catalogue, French. It is generated, so pull the repo rather than working from a
copy.

Ask about any of this.
