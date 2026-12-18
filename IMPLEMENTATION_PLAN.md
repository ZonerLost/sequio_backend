# Implementation plan — the November 23–24 brief

Written 2026-12-05 against `bad0229`, for *Atussa — Developer brief: policy changes of Nov 23–24,
2026*. **Updated 2026-12-07: phases F and G are complete.** It supersedes the November 9 plan, which covered the earlier specification; the phases that
plan delivered are marked **built** below rather than deleted, because what is already done is half
of what a plan is for.

Read `CLIENT_DOCS_REVIEW.md` and `FRENCH_LOCALIZATION.md` alongside it.

---

## The one decision that gates everything

**Section 0 of the brief contradicts itself.** It asks for *destination charges* and, four rows
later, for the owner to be paid *at the planned end of the rental*. A destination charge moves the
owner's share at capture. It cannot pay at the end.

| | Owner paid | Refund mechanics | Status here |
|---|---|---|---|
| **Destination charges** (`destination`, live) | at capture | `reverse_transfer`, `refund_application_fee` | running in production |
| **Separate charges and transfers** (`platform`, built) | at the end of the rental, by `release-owner-payouts` | explicit `reverseTransfer`, which can fail | built, switched off |

Everything in sections 2, 3 and 4 — the deposit, late fees taken from it, claims decided after the
return — assumes the money is still Atussa's at the end of the rental. **Recommend `platform`.**
Until they answer, phases B, C, D and E cannot start, which is why phases F and G are sequenced to
run first and need no answer from anybody.

---

## What is already built

Marked here so the estimate below is only for what is left.

| | Section of the brief | State |
|---|---|---|
| Scheduler with Mongo leases, 4 jobs | infrastructure for §0, §2, §3 | **live** |
| Booking lifecycle, all 9 statuses reachable | §3, §4 | **live** |
| `handover.at` / `returned.at`, backdating, contesting | §4.4 | **live** |
| Cancellation tiers, settlement, refunds | §1.2 | **live**, arithmetic changes — see A3 |
| Refund requests, both sides, admin read-only | §4.2 | **live** |
| Owner cancellation, 7 reasons, three strikes, 30-day suspension | §7.1, §7.2 | **live**, two additions — see F4 |
| Money ledger, append-only | audit | **live** |
| Catalogue: 12 / 88 / 31, classifier, admin dictionary, French names | — | **live** |
| Private media: signed URLs for condition photos and evidence | §4.4 | **live** |
| Notifications in the recipient's language, fr-CA formats | §6.5 | **live** |
| 18+ gate behind a switch, owner tax registration | §6.1 | **live**, Quebec residency is new |
| Reviews only on a completed booking | §7.7 | **live** |
| Price frozen on the booking at creation | §5.3 | **live** |
| Pricing model 2026-11 + `renter_total` tax base | §1.1 | **built, switched off** — see A2 |
| Platform charge model, payout at end of rental | §0 | **built, switched off** — see A1 |

---

## Phase A — Switches and arithmetic — **DONE, live 2026-12-09**

Nothing new is built here. This is turning on what exists and correcting what the brief changed.

### A1. Charge model — **DONE, live 2026-12-09**
Set `STRIPE_CHARGE_MODEL=platform`. Verify against the live Stripe account that a transfer carries
`source_transaction`, because without it every payout fails the moment the platform balance is
short. `paid_out` becomes a reachable `paymentStatus` — the app and the admin panel must be told
before the switch, not after.

### A2. Pricing — **DONE, live 2026-12-09**
Set `PRICING_MODEL=2026-11` and `PRICING_TAX_BASE=renter_total`. Their §1.1 example already matches
our output to the cent ($132.22 / $85.00 / $30.00 / $17.22, invariant holding), so this is a switch
and a regression run, not a build. **Every day it waits costs about $11 per rental-day.**

Answered 2026-12-18 ("YES"): the renter pays the same either way. Their table said the owner gets "85 $ only" when not registered for
taxes. It does not say whether the renter still pays $132.22 in that case and Atussa remits the
whole $17.22, or whether the renter pays less. Our implementation assumes the former. Confirm.

### What A1 and A2 actually did, 2026-12-09

Both were environment changes, not builds, and they were verified against the real database before
being pushed: **637 assertions across 11 suites**, including the 211-check cancellation suite that
proves a booking agreed under the old model still refunds under the old model.

| | |
|---|---|
| Revenue | Atussa keeps **$30.00** where it kept $18.99 — **+$11.01 per $100 rental-day** |
| Renter pays | $132.22, matching the client's own §1.1 example to the cent |
| Owner receives | a clean $85.00, up from $82.75 |
| Charging | **works for the first time** — a destination charge was refused while no owner is onboarded; a platform charge needs nothing from them |
| Payouts | still skipped: of 12 owners, **0 have `payoutsEnabled`** |

Four suite assertions had to be rewritten rather than re-pointed. They asserted the switches were
**off** — correct while they were, and a test pinning the revenue gap in place once the client said
otherwise. The safety property was kept and moved to where it actually lives: not "the current value
is the old model", but "**only the exact string selects the new model**, so a typo, an empty value or
an unset variable falls back", which holds whatever the deployment says. One of them —
"no payment outside this test has been charged as platform" — was a time bomb that would have failed
the first time a renter actually paid; it now asserts that every payment *records* which model it was
charged under, which is the thing the payout job depends on.

**Closed 2026-12-18.** The client answered "YES" — the renter pays $132.22 either way, which is what was already built. Their table said the owner gets "85 $ only" when
not registered for GST/QST and does not say whether the renter pays less. This implementation has
the renter pay $132.22 either way. **0 of 12 owners have any tax registration recorded**, so that is
the only path that runs. Asked 2026-12-09.

### A3. Refunds now pro-rate Atussa's own commission — **DONE 2026-12-09**
§1.2 is a real change. Today the 24–48h tier retains the full Atussa cut; their worked example
keeps only half of it (renter back $57.50, owner keeps $42.50, **Atussa keeps $15**). The rule is
now one line — *the same percentage of every part* — which is simpler than what we have, but it
touches `cancellation.helper.ts`, the settlement figures the payout job reads, and the 211-check
cancellation suite.

---

## Phase B — When the renter is charged — **DONE on the backend; the saved-card window is inert until the app ships its screen**

§0. Replaces "charge at booking" with three windows, and is the first thing that needs new
scheduler work.

| Booking made | What happens |
|---|---|
| under 48h before the start | charge immediately |
| 48h to 7 days | authorize at booking, capture 48h before the start |
| more than 7 days | save the card, charge 48h before the start |

All three windows are built and live:

- **A saved card is a `SetupIntent`**, not an authorization — a hold taken a month ahead is dead
  long before the rental. Built: `POST /payments/setup-card`, `recordSavedCard`, and the
  `setup_intent.succeeded` webhook branch. **It stays switched off until the app can confirm a
  SetupIntent**, which is the app team's gap, not the client's.
- **A capture job** at −48h: `capture-due-payments`, claimed through `captureInitiatedAt` because an
  increment is not a claim.
- **Failure handling**: `expire-unpaid-captures` tells the renter, gives them 24 hours, then cancels
  with no strike and no `OwnerCancellation` row — the absence of the row is what makes "no penalty"
  true by construction.
- `advance-booking-states` still refuses to move an unpaid booking to `ready_for_handover`.

---

## Phase C — Security deposit — **DONE 2026-12-10**

§2, and the largest single piece. Blocked on A1.

- Authorize a hold, **valid until 3 days after the end of the rental** (24h to claim + 48h to
  respond + Atussa decides).
- **Automatic renewal.** New hold before the old expires, release the old only once the new one
  succeeds, notify the renter. On failure: 24 hours to add a card or return the item, else the
  late-return rules start. A scheduler job, fully automatic, and the order matters — releasing
  first and failing second leaves the rental unsecured.
- **Warn the owner before he accepts** a rental longer than a hold can cover (§2.3), and let him
  refuse.
- One single capture for late fees and damage together (§0), never two.
- Release when nothing is claimed.

**The known limit stays**: a hold is 5 days on Visa and 7 elsewhere, extended holds are
request-only and not guaranteed per card. Renewal is what makes a 20-day rental possible, and a
renewal can be declined. The brief accepts this.

---

## Phase D — Late returns — **DONE 2026-12-10**

§3. Depends on C, because every fee here is taken from the deposit and capped by it.

- **"Request an extension"** — renter asks, owner accepts, extra days charged as a normal rental.
  New flow, new money path, new notifications.
- **The late-fee ladder** — nothing under an hour, half a day to five hours, one day at five hours,
  then a day per 24 hours. Measured from the **planned** end of the rental, which means
  `rentalEndsAt()` and the listing's own time zone, not `endDate` as stored (DO-NOT #16).
- **No late fee when the delay is the owner's fault**, which is a human judgement and therefore an
  admin action, not a rule.
- **"Item not returned"** — available an hour after the planned end; reminders by notification,
  email and SMS; after 24 hours the renter's account is blocked, the deposit is captured and the
  case is marked. Reversible if the item turns up.

---

## Phase E — Problems and claims — **DONE 2026-12-10**

§4. Depends on C.

- **At pickup** (§4.1) — "not handed over" and "not as described", with photos. **Freezes the
  owner's payment**, which is only possible under the platform charge model. Not handed over
  refunds 100%; misleading is decided case by case.
- **During the rental** (§4.2) — "it stopped working". A breakdown refunds the unused days
  pro-rata, the same percentage across fees and taxes, which reuses A3's arithmetic.
- **After the return** (§4.3) — owner claims within 24h, renter responds within **48h** (was 24h),
  Atussa decides. The decision settles the deposit and nothing else, and the screen must carry
  their exact sentence in both languages.
- ~~**The open question that has never been answered**~~ — **answered 2026-12-09: the existing
  Disputes module.** A claim and a dispute would otherwise be two tables holding the same evidence
  about the same booking, with two admin screens. Extending `dispute.model.ts` also inherits the
  interlock that matters most: `release-deposit-holds` already refuses to release a hold while a
  dispute is open, and a separate table would have needed that written again — forgetting it would
  release the deposit out from under the claim.

**Phase E is built.** The remedy is a suggestion for an administrator, never an automatic refund
— their own brief says Atussa checks the proof, and a claim is one party's unverified account. The
payout freeze is per booking rather than per owner, and `after_return` deliberately does not freeze
it, because section 3 forbids making the rental payment wait on a claims window.

---

## Phase F — Trust and safety — **DONE, deployed 2026-12-07**

§5 and §7. Needs no decision from anybody, which is why it runs first.

1. **Text filter** (§5.2) — block links, emails, street addresses, 7+ digit runs and emoji walls in
   titles, descriptions and messages before a booking is confirmed, including the obfuscated forms
   their brief names ("site point com"). Expect to tune it: "2024 model, 1800 W" must pass.
2. **Report buttons** (§5.2, §7.6) on listings, profiles, messages and reviews. Only
   `POST /users/:userId/report` exists today.
3. **Address privacy** (§5.4) — area before a booking is confirmed, exact address after. The
   `geoPrecision` field already distinguishes a city point from a building.
4. **Suspension cancels future bookings** (§7.2) — today it only blocks new ones. Their rule
   cancels every future booking with a 100% refund and a message, while rentals already under way
   run to their end.
5. **Force majeure** (§7.3), **fraud freeze** (§7.5 — suspend and hold pending payouts), **deals
   outside the app** (§7.4), **admin review removal** (§7.7).
6. **Search ranking** (§5.5) — distance, rating, price and listing quality as the primary order,
   with a visible "Featured" / « Mis en avant » label. Today a boosted listing leads every sort but
   distance, which their rule changes.
7. **Listing rules** (§5.1) — one item and one category per listing, and owners may not write their
   own money, deposit, cancellation or damage terms.

---

## Phase G — Accounts, identity and legal — **DONE, pending deploy**

§6. Also needs no decision.

1. **Terms versioning** (§6.4) — acceptance at signup, at publishing and at booking; store who,
   which document, which version, which language, and when; a version bump notifies everyone and
   requires re-acceptance; every old version kept. **And it answers their question: yes, they can
   publish a new version themselves from an admin page, with no app release.** Same pattern as the
   catalogue dictionary.
2. **Stripe Identity** (§0, §6.1) — ID and selfie before publishing a listing and before a renter's
   **first booking**. Documents stay at Stripe. Roughly $2 per check, which is a per-user cost they
   should see modelled before launch.
3. **Quebec residency** (§6.1) on both sides. The 18+ gate already exists behind `AGE_VERIFICATION`
   and this rides on the same switch, which matters because **zero of 37 accounts hold a date of
   birth** — turning either on without a collection period locks out every existing user.
4. **French-first legal text** (§6.5), which needs their final documents.

---

## Phase H — Data residency (1½ weeks) — **their decision, not scoped in the total**

Their own question. Today: the database is in **ca-central-1 (Montréal)**; the API servers, and
**every uploaded photo** — profiles, listings, pickup and return condition photos, claim evidence —
are in **us-east-1 (Virginia)**. The Stripe platform account is US-registered.

Moving the photos is not a setting: five collections store the bucket URL verbatim, and
`getPresignedUrl` and `deleteFromS3` both recover the object key by splitting on
`.amazonaws.com/`. So it is a bucket copy, a data migration and a code change, done in that order
with the old bucket readable throughout.

Moving the compute is separate and cheaper — the ALB and Fargate service already exist and would be
recreated in `ca-central-1`. App Runner is closed to new customers and is the thing being left
behind anyway.

---

## What phases F and G actually shipped

Both are complete and in production (G pending one deploy). Twelve sections of the brief, plus
two bugs found on the way.

| Section | | Commit |
|---|---|---|
| §5.1 | One item per listing, no owner-written money/deposit/cancellation/damage terms | `02536af` |
| §5.2 | Contact details blocked in listings and early messages | `3d9e987` |
| §5.4 | Exact address hidden until a booking is confirmed | `5fef913` |
| §5.5 | Ranking by distance, rating, price and quality; boost as a lift; `featured` label | `70fb24c` |
| §6.1 | Quebec-only, behind a switch | `6b4cc0d` |
| §6.1 | Stripe Identity, behind a switch | `2e6d8b1` |
| §6.4 | Legal document versions, acceptance records, the admin publishing page | `837a03a` |
| §7.1 | Cancellation reasons classified against their list | `e4cba83` |
| §7.2 | A suspension cancels the owner's future bookings | `640da4e` |
| §7.4/7.5 | Enforcement record and payout freeze | `c6a3f08` |
| §7.6 | Report buttons on listings, profiles, messages and reviews | `586e2a9` |
| — | **Ratings were permanently zero** since launch, and are fixed and backfilled | `3a13689` |
| — | **The live API docs carried no `/auth` endpoints**, from one duplicate YAML key | this commit |

### Four things ship switched off, and they are one conversation

`AGE_VERIFICATION`, `TERMS_ENFORCEMENT`, `RESIDENCY_ENFORCEMENT` and `IDENTITY_VERIFICATION` all
default to `off`. Three of them because the live data says enforcing would lock almost everybody
out, and the numbers are not close:

| Rule | What enforcing today would do |
|---|---|
| 18+ | 0 of 37 accounts have a date of birth |
| Terms acceptance | the deployed app has no checkbox, so every sign-up, listing and booking fails |
| Quebec only | admits **1 of 39** accounts, refusing 11 of the 12 owners |
| Identity | works on day one, and **charges about $2 per member** |

All four prompt through the profile at every setting, so the app can collect what is missing long
before anything is refused. The client needs to decide, once: what happens to the accounts that
predate each rule, and whether they will pay per head for identity.
---

## The blocker cleared on 2026-12-09

**Section 0 is answered: the owner is paid at the END of the rental.** Their words: *"If a refund is
needed, for example because the item doesn't work, or the renter returns it early and asks for a
partial refund, it's better to pay the owner only once the rental is over."*

That picks `STRIPE_CHARGE_MODEL=platform`, which is already built, already tested and switched off.
**Phases A–E are unblocked.** Two other answers land with it:

- **Claims belong to the existing Disputes section** — the question open since October. Phase E
  extends `dispute.model.ts` instead of building a second system holding the same evidence about the
  same booking, with two admin screens. That is the cheaper half of the two readings.
- **Instant bookings confirm automatically** — done, outside the phases.

### A1 is now the next thing to do, and it is bigger than a variable

Flipping to `platform` **makes charging work for the first time**: the live `destination` charge is
refused because no owner has reached `active` on Stripe, while a platform charge needs nothing from
the owner. But `release-owner-payouts` will then report `skipped_owner_payouts_not_enabled` for every
owner until each finishes Stripe's hosted onboarding — money collects at Atussa and owners are not
paid. Nobody can do that for them; the platform cannot accept Stripe's terms on an owner's behalf.

So A1 has a prerequisite the plan did not previously name: **at least one owner through Stripe
onboarding, and a real transfer proven.** Until then the switch is safe to throw but only half of it
works.

And before the switch, not after: `paid_out` becomes a reachable `paymentStatus`, so the app and the
admin panel must be told or they will offer Pay Now on a settled booking.

### Correction, 2026-12-09: phases C, D and E are NOT blocked

An earlier note here said Phase C could not start until the client said who sets the security
deposit and how much. **That was wrong, and the answer had been in their 27 November brief the whole
time** — `CLIENT_DOCS_REVIEW.md` records it: the deposit returns as a **per-listing, owner-chosen
amount**, held as a card pre-authorization and never charged upfront. The owner sets it, in
`item.depositAmount`, which already exists on the model.

The hold-length problem is answered too, by their own §2.3: **warn the owner before he accepts a
rental longer than a hold can cover, and let him refuse.** That is the single-hold design, specified
by them rather than chosen by us.

Only two of our questions are genuinely unanswered, and both are edges we raised rather than
requirements of theirs:

- **Q6(a)** — when an accepted-but-unpaid booking should expire and free the dates. Partly overtaken
  by §0's 24-hour grace after a *failed* capture, which is built; what is still open is a renter who
  never attempts payment at all.
- **Q6(b)** — what marks a rental complete. It matters more than it did, because the owner's payout
  now hangs off the rental period ending.

Neither blocks the deposit, the late-return rules or the claims process.

### The four rules are decided and still cannot be turned on

`all` on all four — no check at sign-up, every check at renting or listing, which is where the gates
already sit. Grandfathering is settled too: *"apart from me, I believe they are all testers."*

It is not executable yet, and only one of the two reasons is the app's. Measured 2026-12-09: **0 of
39** members have a date of birth, **1 of 39** normalises to Quebec, **0** are identity verified —
the app has no field for any of it. And **0 legal documents are published**, which no app release
fixes: `TERMS_ENFORCEMENT=all` refuses every listing and booking while there is nothing to accept.

**Order: app ships the four screens → client publishes the legal documents → switches flip.**

### What remains

| | | |
|---|---|---|
| A | Switches and refund arithmetic | **DONE, live 2026-12-09** |
| B | Charging schedule | **DONE** — saved card inert pending the app |
| C | Security deposit | **DONE 2026-12-10** |
| D | Late returns | **DONE 2026-12-10** |
| E | Problems and claims | **DONE 2026-12-10** — an extension of Disputes, not a new module |
| | **Remaining** | **nothing. A–E are all built.** |

Nothing in A–E is blocked on the client any more. The two things that are theirs — publishing the
legal documents and getting owners through Stripe onboarding — run in parallel with the build.

---

## Sequencing

```
now ──► F  Trust and safety      ─┐
        G  Accounts and legal     ├─ neither needs an answer
        A2 Pricing switch        ─┘  (A2 needs one word)

their answer on section 0 ──► A1 ──► B  Charging schedule
                                └──► C  Deposit ──► D  Late returns
                                                └─► E  Claims
their answer on claims vs disputes ──────────────► E
```

**The critical path runs through two sentences from the client**, not through development. F and G
are five weeks of work that can start before either arrives.

### Effort, one backend developer

*The original estimate, kept as a record. See **What remains**
above for what is actually left: phase E.*

| Phase | | Weeks |
|---|---|---|
| A | Switches and refund arithmetic | 1.5 |
| B | Charging schedule | 2 |
| C | Security deposit | 3 |
| D | Late returns | 2.5 |
| E | Problems and claims | 3 |
| F | Trust and safety | ~~2.5~~ **done** |
| G | Accounts, identity and legal | ~~2.5~~ **done** |
| | **Remaining** | **12 weeks**, all of it A–E |
| H | Data residency, if they want it | +1.5 |

Excludes the Flutter app, the admin panel, translation and legal review. The app side alone is
substantial — see `BACKEND_CHANGES_FOR_APP_DEV.md`, which already lists 12 sections of catch-up
before any of this.

With the app and the panel moving in step and nothing blocking, **four months** is the honest
figure. It was six to eight weeks before this brief.

---

## Risks worth naming now

- **No owner has completed Stripe onboarding.** A real payout has never run. This has been the
  oldest open item since October and it blocks proving A1, B and C end to end — not building them.
- **The platform account is US-registered** while owners are Canadian. Stripe refused a test charge
  in October for a different reason (incomplete onboarding), so the cross-border question remains
  formally unproven. An account's country cannot be changed after creation.
- **Stripe Identity and the per-account fees** (§0: ~$2/owner/month, ~$2/ID check, 0.25% + $0.25
  per payout) are real unit costs nobody has modelled against the 15% + 15%.
- **The text filter will produce false positives.** Budget tuning time; a filter that blocks "1800
  W" teaches people to work around it.
- **Claims versus Disputes is still unanswered** after six weeks of asking. Phase E is three weeks
  of work pointed at a question nobody has resolved.
