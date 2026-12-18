# Backend update — 18 December 2026

Everything below is **live on both origins** (`471afb9`). Three things landed today that need
something from you, and one of them you can test in ten minutes.

---

## 1. Push notifications are live — please confirm one lands on a handset

The client supplied the Firebase credential this morning. `sendFCMPush` was a `// TODO` from launch
until today; it now sends for real, and the credential is configured on both origins.

**This is the one thing we cannot test from here.** We have proved the whole chain except the last
hop: Google issues the access token, FCM accepts our authenticated request, and a deliberately fake
device token comes back correctly rejected. What is untested is a real token on a real device.

**What we need:**

1. Register a real token through `POST /users/fcm-token` — the endpoint has existed since launch and
   has always stored the token; nothing was ever sent to it.
2. Trigger something that notifies — a booking request is easiest.
3. Tell us whether the push arrived, and what the lock screen said.

**Two things to know while you test:**

- **The push is rendered server-side, in the recipient's language.** The operating system draws a
  push from `title`/`body`, so there is no client code between us and the lock screen — a French
  member gets French text and your app does not translate it. If the text arrives in the wrong
  language, that is our bug, not yours.
- **A dead token is cleared automatically.** If FCM answers `UNREGISTERED` — an uninstalled app, a
  reset device — we unset `fcmToken` rather than retrying forever. So if push stops working for a
  tester after a reinstall, re-register the token; we will not be holding the old one.

`data` carries `screen` and the relevant id (`bookingId`, `disputeId`), so a tap can route straight
to the right page.

---

## 2. Sign in with Apple is live (#15)

```jsonc
POST /auth/apple
{ "identityToken": "...", "authorizationCode": "...", "firstName": "...", "lastName": "...", "language": "en" }
```

Returns the **same payload as `/auth/google`** — access token, refresh token, sanitised user.

**`APPLE_BUNDLE_ID` is configured as `com.atussapp.app`**, which is the value from your report.
**Please confirm that matches your Xcode target exactly.** The audience check is what stops a token
Apple signed for a *different* app being accepted here, so if the value is wrong **every sign-in
fails with a generic 401 that says nothing about why** — by design, because the reason belongs in our
logs rather than in a response an attacker can read.

Three Apple-specific behaviours are handled for you:

- **The name arrives once.** Apple sends it on the first authorization only, and never inside the
  token. Send what you have; a returning user's request carrying no name is normal, and an existing
  account is never overwritten with "User".
- **A private relay address is accepted** and stored like any other. It is deliverable and forwards.
- **We key on Apple's `sub`, not the email** — somebody who hides their address once and not another
  time would otherwise look like two people.

The biometric login you shipped (Keychain/Keystore + `POST /auth/login`) is sound and needs nothing
from us. If you would rather stop storing the password, a device-bound `/auth/biometric/*` pair is a
real improvement — say the word and we will scope it.

---

## 3. The legal documents are published — you can build the screens now

All five are live at **version 2.6**, in **French and English**, dated 10 December.

| slug | French title |
|---|---|
| `terms_of_use` | Conditions d'utilisation |
| `privacy_policy` | Politique de confidentialité |
| `rental_policy` | Politique des biens interdits et restreints |
| `claims_policy` | Politique de location, de dépôt et de réclamations |
| `learn_more` | Dépôt de sécurité : comment protéger votre objet |

**`GET /legal` changed shape today, and this is the moment to read it** — it was returning the full
text of all five documents in **both** languages (about 100 KB) with `title` and `content` left as
`{ fr, en }`, while `GET /legal/:slug` resolved them to strings. One concept, two shapes. Nothing
consumed it yet, so we fixed it before you built against the wrong one.

```jsonc
GET /legal            // 798 bytes now
[
  { "slug": "terms_of_use", "version": "2.6", "title": "Conditions d'utilisation",
    "language": "fr", "publishedAt": "2026-12-18T..." }
]
```

- **No `content`** — a list screen needs titles. Read the document when somebody opens it.
- **`language` says which translation the title actually is**, so never assume it is the one you
  asked for. A document may ship in French alone.
- **French is served by default**, which is the reverse of the rest of this API. The client's spec
  requires it, and in Quebec the French version is the one that governs. Pass `?lang=en` or
  `Accept-Language` for English.

### The flow you can now build

1. `GET /legal/pending` → what this member still has to accept. **It prompts at every setting**,
   including today's, which is exactly so you can build and test the whole flow before anything is
   refused.
2. Show the document from `GET /legal/:slug`.
3. `POST /legal/accept { slug }` → records it.

**You cannot name the version you are accepting** — it is resolved server-side from what is
published. A client that could name its own could record an acceptance of text the person never saw.

**The acceptance stores which translation was read**, so show the member the language you then tell
us about, rather than the device's.

> **Nothing is enforced yet.** `TERMS_ENFORCEMENT` is still `off` and refuses nobody. It moves when
> your terms checkbox ships — and the compliance gate it belongs to also needs the date-of-birth and
> province fields. Build against `pending` and you will be ready on the day it flips.

---

## Still open: the socket split (#3)

Unchanged, and it is ours to decide rather than code: either a Redis adapter (a new dependency, so a
full image build and a running cost) or moving REST onto the ECS origin (no new cost, but the REST
base URL changes for you).

**Keep your polling fallback.** We will tell you the moment this ships so you can switch it off with
your build flag.

---

## Where this leaves your list

| | |
|---|---|
| **Confirm the Apple bundle id** | one message, and it unblocks Apple sign-in |
| **Test one push on a real device** | the only part of the chain we cannot verify |
| **Build the legal screens** | `pending` → read → accept |
| Still outstanding from before | §17 `paid_out`, §19 deposit field + not-returned button, §20 extensions, §21 claims, §16 "tu" |

Full reference is `APP_DEV_HANDBOOK.md` in the repo — generated, so pull rather than working from a
copy. `QA_RESPONSE_2026-12-18.md` covers your QA report point by point.
