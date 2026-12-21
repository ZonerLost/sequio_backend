# Backend update — reply to your hand-off of 2026-12-18

Everything in your sections C, D, E, G and J is done and deployed. Below is each item, what changed,
and the three things that are yours.

---

## 1. New: item responses carry display labels (your section G)

**Stop building labels from slugs.** Every item read path now returns a `labels` object next to the
existing fields:

```jsonc
{
  "category": "tools_home_improvement",   // unchanged — still the identifier
  "subCategory": "power_tools",           // unchanged
  "condition": "good",                    // unchanged
  "taxonomy": { "category": "tools_home_improvement",
                "subcategory": "power_tools",
                "itemType": "drill" },
  "labels": {
    "category": "Outils et rénovation",
    "subcategory": "Outils électriques",
    "itemType": "Perceuse",
    "condition": "Bon état",
    "language": "fr"                      // which language these were rendered in
  }
}
```

On `GET /items`, `GET /items/feed`, `GET /items/:id` and `GET /items/my-listings`.

**Language** is `?lang=` first, then `Accept-Language`, then English — same order as `GET /legal`.
You already send `Accept-Language`, so this works with no change on your side; send `?lang=` if you
want to be explicit.

Notes:

- **Every slug field keeps its exact value.** Nothing you read today changes. `labels` is additive.
- **Render `labels`, don't derive from the slug.** `home_kitchen` is "Home & Kitchen", not
  "Home kitchen" — the underscore swap is wrong in English too, not only in French.
- **A `null` means the catalogue has no name for that slug.** That happens for `category: "other"`
  (no home in the tree) and for a retired node. Fall back to your own rendering there; everywhere
  else the label is authoritative.
- **A node the client hasn't translated yet returns its English name**, not a machine-made French
  one. 11 of 131 nodes are in that state, mostly the restricted item types.
- You can drop the `GET /items/catalog` lookup on detail and browse screens. Keep it for Add Item,
  where you need the whole tree to populate pickers.

**Condition** labels (`New / Like new / Good / Fair`, `Neuf / Comme neuf / Bon état / État
acceptable`) — the client supplied no French for these, so they are ours. Tell us if they send
their own wording and we'll swap it.

**Price units** ("Per Day") are still yours. They are not catalogue nodes and the client's
translations don't cover them; if you want them from the API, say so and we'll add them the same way.

---

## 2. `chargeWindow` has one spelling now (your section G)

`deferred` is gone. The three windows are:

| `chargeWindow` | When | What happens to the money |
|---|---|---|
| `immediate` | rental starts in **under 48 h** | charged in full at confirmation |
| `authorize_then_capture` | **48 h – 7 days** out | card **held** at confirmation, captured 48 h before the start |
| `save_card` | **more than 7 days** out | card saved; see `fellBackToImmediate` below |

`save_card` currently charges immediately, because a SetupIntent needs a screen that doesn't exist
yet. The response tells you so — `fellBackToImmediate: true` and `fallbackReason` — so you can show
the renter the truth rather than "we'll charge you later".

You read `authorizationOnly` and `alreadyAuthorized`, which both still work. Nothing to change
unless you want to show the window.

---

## 3. Notifications now follow the reader (your section D)

`GET /notifications` re-renders each row in the request's language instead of the language it was
created in. A member who switches to French sees their whole history in French.

- Send `Accept-Language` (or `?lang=`). You already do.
- `renderedLanguage` on a row tells you a re-render happened.
- Rows written before the i18n work have no `i18nKey` and come back exactly as stored — unchanged
  behaviour, not a bug.
- Amounts and dates are re-formatted too, so a French row says `25,00 $`, not `$25.00`.

---

## 4. Legal documents: paragraphs reflow (your section E)

`GET /legal/:slug` joins the hard line breaks that were inside paragraphs. Numbered headings still
stand alone on their own line, so you can style them.

Keep sending `lang` — `GET /legal` answers in French unless `?lang=en`, and that behaviour stays.

---

## 5. Cancellation quote is localisable (your section C)

`GET /bookings/:id/cancellation-quote` returns:

- **`conditionCodes`** — stable codes for each condition sentence, so you render your own French
  instead of parsing our English. The English `conditions` array stays for now; switch to the codes.
- **`startsAtTimeZone`** — the listing's own IANA zone (e.g. `America/Toronto`), so you can format
  `startsAt` in the zone the rental actually happens in rather than the phone's.

`startsAt` is unchanged and still a real instant. Deadlines are measured from the listing's local
time, not from the stored calendar date — a Montreal rental starting "Dec 23" starts at 09:00
Montreal time, not 00:00 UTC.

---

## 6. The held booking captures at 15:00 UTC today (your section F)

Booking `6b24ebc7dbfb36cee39a849b`, PI `pi_3UnwKzR3j2YweSF32EZ31moy`, CA$132.22.

**Not yet captured at the time of writing** — it is due at **2026-12-21 15:00 UTC** and everything is
in place for it: exactly one payment row, `status: "authorized"`, `captureDueAt` at 15:00 UTC, 0
attempts, no claim held, and Stripe reporting the intent `requires_capture` with the hold 2.9 days
old against a ~7-day limit.

When it runs, expect `paymentStatus: "paid"` on the booking and `status: "completed"` on the payment.
We'll confirm the actual outcome rather than leave you to infer it.

**One thing worth knowing, because it nearly cost you a wrong bug report.** While checking this
booking we found it had **two payment rows pointing at the same PaymentIntent**. Adding the
`authorized` status on 17 Dec broke the lookup that reuses an existing row, so a repeat
`create-intent` wrote a second one; Stripe's idempotency key returned the same intent, so nothing
looked wrong from your side. At capture time the job would have captured once, failed the second
with "already captured", **told the renter their payment failed**, and cancelled a paid booking a
day later. Fixed about ten hours before that would have happened — the duplicate is removed, the
lookup matches both statuses, and a unique index now makes two rows for one intent impossible.

Nothing for you to change. Mentioned so that if you ever see a payment-failed notification on a
booking that is plainly paid, you tell us rather than working around it.

---

## 7. Your QA data (your section J)

**The listing "QA Cordless Drill" is paused, not deleted** — `isPaused: true`. It's out of browse
and search; it still resolves by id, and all 4 bookings that reference it are intact. Verified
against the live feed: 21 listings returned across all pages, none of them QA.

Deleting it would have broken those 4 bookings — bookings reference items by id and nothing in this
codebase hard-deletes a listing. If you want it fully gone, delete the 4 bookings first and tell us.

Everything else on your list we left alone. Say the word if you want any of it cleared.

---

## 8. Answers to your section I

- **`exceedsDepositHoldWindow: true`** — the rental now ends more than 7 days after the deposit hold
  was taken, so the hold will expire before the item comes back. Show the renter nothing special;
  show the **owner** that the deposit can't cover this extension. Treat it as informational, not a
  blocker — it does not refuse the extension.
- **`totalDays` is end-exclusive.** 11 Jan → 12 Jan is **1 day**. A same-day booking is **refused**
  (422), not billed as zero: the validator requires `endDate > startDate`. Use the server's value;
  don't compute your own.
- **`deposit.ownerSetAmount` absent is not final.** It means the owner was never asked — there is no
  deposit field on the deployed Add Item screen. It becomes editable as soon as that ships, so
  "Not set by the owner yet" is right, and a call to action aimed at the owner is reasonable.
- **Refund-request field names** (`requestedCents`, `approvedCents`, `decision.note`, `decision.at`)
  are stable. We won't rename them without telling you first.
- **`GET /legal` defaults to French.** Staying that way.

---

## 9. Three things that are yours

### a. Firebase — your config is a placeholder, so push can't work

Your app ships `zip-peer-placeholder`. The real project is **`atussa-dece2`**. You need:

- `google-services.json` (Android) and `GoogleService-Info.plist` (iOS) from that project
- an **APNs key** uploaded to it, or iOS push fails silently even with the plist in place

The backend half is live and verified against the real credential — Google issues a token and FCM
accepts our messages. Nothing will arrive on a device until the app is pointed at `atussa-dece2`.
Ask the client for the two files; they own the Firebase console.

### b. Apple sign-in needs a real device test

`POST /auth/apple` is live and `APPLE_BUNDLE_ID` is set to `com.atussapp.app`, matching yours. We
verified it against Apple's live signing keys and against forged tokens, but never against a real
token from a real device. Confirm on your first iOS build, once the App ID has the Sign in with
Apple capability. A token signed for a different app is rejected by design.

### c. Sockets: don't rely on server-pushed events from REST actions yet

This is your finding #3 and it's still open. Sockets run on the CloudFront/ECS host; REST runs on
App Runner. An event emitted by a REST handler never reaches a socket on the other host. Chat
socket-to-socket works; a notification triggered by a REST call does not arrive live.

Until that's resolved, **refresh after a REST action that should produce an event** rather than
waiting for the socket. It's an infrastructure decision on our side, not a code change, and we'll
tell you when it lands.

---

## Not changed, so you know

- `POST /chats/:id/messages` keeps returning bare `itemId` / `bookingId` on POST and populated
  objects on GET. Your handling is correct.
- `GET /payments/my` still hides abandoned `pending` rows older than 24 h. `authorized` rows are
  never hidden whatever their age — the card is held and the capture may legitimately be days out.
- Status strings are unchanged. `accepted` is still the database value; map it to "Confirmed" in the
  UI, never in a query.
- `paymentStatus` can be `paid`, `partially_refunded`, `payout_pending` or `payout_initiated` and
  all four mean **paid**. Don't test `=== "paid"`.
