# Owners can't be paid — the app never prompts them to set up payouts

**0 of 12 owners has completed Stripe payout setup.** The screen works. Nothing leads them to it.

This is not a backend gap — the endpoints have been live since November — and it is not owner apathy.
It is a missing prompt.

---

## The problem

Today the only route to payout setup is:

```
Profile → Settings → "Payout Information"
```

A passive menu row. An owner has to go looking for a thing they do not know exists. Nothing prompts
them when they publish a listing, nothing flags it on earnings, nothing says a word when a booking
is accepted.

**What that costs.** If a rental completed today: the renter's money lands in Atussa's Stripe
account, the app shows the owner their earnings, and **nothing arrives in their bank**. The payout
job skips them every 15 minutes with `skipped_owner_payouts_not_enabled`. The owner's first signal
that something is wrong is money not turning up.

## Why the owner has to do it themselves

Worth knowing so the copy you write is accurate.

When a renter pays, the money goes into **Atussa's own** Stripe account — that is the agreed model
(the owner is paid at the end of the rental), and it is what lets a renter pay without the owner
having done anything first.

To send an owner their share, Stripe needs a *connected account* for them. The backend creates that
part automatically. But Stripe will not release money out of it until the owner personally supplies
their legal name, date of birth, address and bank account, and accepts Stripe's terms. That is
anti-money-laundering law, not a Stripe preference: Stripe has to know who it is sending money to.

**So nobody can do it for them** — not Atussa, not support. The only lever is asking the owner, at a
moment when they care.

---

## Everything you need is on one endpoint

`GET /users/payout-account`

```jsonc
{
  "state": "not_connected",   // not_connected | pending | restricted | active
  "connected": false,
  "payoutsEnabled": false,    // false = cannot receive money, full stop
  "chargesEnabled": false,
  "detailsSubmitted": false,
  "requirementsDue": [],      // what Stripe is still waiting for, if anything
  "disabledReason": null,
  "actionRequired": true,     // <-- read this one
  "bankLast4": null,
  "bankName": null
}
```

**`actionRequired` is the only field you need to decide whether to prompt.** It is true whenever the
owner must do something, whatever the underlying Stripe state. You do not have to interpret
`state`, `requirementsDue` or `disabledReason` — that interpretation is already done server-side,
deliberately, so the app and the admin panel cannot disagree about whether somebody is set up.

Use the others only for the detail line: `requirementsDue` to say *what* Stripe wants,
`bankLast4` to confirm success ("paying out to ••1234").

The four `state` values are `not_connected` (never started), `pending` (started, Stripe still wants
something), `restricted` (Stripe has blocked it — read `disabledReason`) and `active` (done). Only
`active` means money can move, and it is the same thing as `payoutsEnabled: true`.

`POST /users/payout-account/onboarding-link` returns a fresh **single-use** Stripe URL. Open it in a
webview or external browser. `PayoutController` already does this, so the work is wiring, not new
code.

---

## The four places to prompt

In priority order. The first is worth more than the other three together.

### 1. Immediately after publishing a first listing

The moment they have committed something. One sheet, not a toast:

> **Set up payouts**
> You'll need to add your bank details before you can be paid for rentals. Takes a couple of
> minutes.
> [Set up now] [Later]

"Later" must be allowed — blocking the listing would cost Atussa inventory to solve a problem that
is not yet urgent.

### 2. A persistent banner on the earnings and bookings screens

While `actionRequired` is true. **Persistent, not a toast** — it has to still be there tomorrow,
because the owner who dismissed it today is exactly the one who needs it.

> ⚠ Payouts aren't set up. You won't receive money until you finish. [Set up]

### 3. When a booking is accepted

Now it is concrete money, which is when people act:

> You've earned $85.00 from this rental. Set up payouts to receive it. [Set up]

Read the figure from the booking's `pricing.ownerPayout.amount` — **not** the renter's total. Those
are different numbers and showing an owner the renter's total invites them to think that is their
share.

### 4. A badge on the Profile → Settings row

So the existing route stops being invisible. Cheapest of the four; do it anyway.

---

## One blocker to handle

**An owner who signed up with a phone number and no email cannot start at all.** Stripe's Accounts
API requires `contact_email`, and a phone-only account has none.

The API returns a message containing **"add an email address"**.
`PayoutController._isMissingEmailError` already detects this and routes to Edit Profile — make sure
that path is still reachable from each new prompt you add, rather than leaving the owner at an error.

Currently 0 of the 12 real owners are affected, so this is a guard rather than a live problem.

---

## Where the 12 owners stand

| | |
|---|---|
| Owners with a listing | 12 |
| Stripe account created (tapped the button at least once) | 2 |
| Completed the form — **can actually be paid** | **0** |

*Checked against production 10 December 2026.*

---

## Checklist

- [ ] Read `actionRequired` from `GET /users/payout-account`
- [ ] Prompt after a first listing is published (highest value)
- [ ] Persistent banner on earnings/bookings while `actionRequired` is true
- [ ] Prompt on booking accepted, showing `pricing.ownerPayout.amount`
- [ ] Badge the Profile → Settings row
- [ ] Keep the "add an email address" path reachable from every new prompt
- [ ] Confirm success by showing `bankLast4` once `payoutsEnabled` is true

Nothing on the backend blocks any of this.
