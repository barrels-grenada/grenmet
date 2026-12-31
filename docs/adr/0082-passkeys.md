# ADR-0082: Passkeys for the Barrels login

## Status

Accepted 8 Dec 2026 (owner decision, issue #3089). The owner approved passkeys
and the two dependencies, `webauthn` (py_webauthn) for the API and
`@simplewebauthn/browser` for the web through the pnpm catalog. Slices 2 to 6
are built (PRs #3103, #3138, #3229, #3310, #3323; `src/auth/passkeys`), and so
is slice 7, the end-to-end journey (#3096, closed 11 Dec 2026):
`apps/web/auth/e2e/passkey.spec.ts` with a virtual authenticator in
`tests/kit/virtual-authenticator.ts` (checked 12 Dec 2026). Everything sits
behind the `passkeys` flag.

Builds on:
- [ADR-0016](0016-app-scoped-accounts-and-sessions.md), which named passkeys as
  the recommended next sign-in method;
- [ADR-0059](0059-sign-up-paths-by-kind-of-user.md), which cites the research
  and left passkeys to "a separate record";
- [ADR-0080](0080-barrels-access-model.md), which sets two-step and step-up by
  risk level.

Fits the same-night decisions: #3081 (self-service apps let everyone straight
in), #3083 (an inline "Confirm it's you", 10-minute freshness), #3084 (two-step
setup in one step), #3087 (one email box first, Google One Tap) and ADR-0081
(end-to-end testing, PR #3077).

The owner's rule: sign-in must be very simple and safe.

## What a passkey is, in plain words

A passkey replaces the password and the emailed code with the lock on your
phone or laptop. When you make one, your device creates a pair of keys. The
public half goes to Barrels; the private half never leaves the device (or your
Apple, Google or Microsoft account, which keeps a protected copy so a new phone
gets it too). To sign in, Barrels sends a random challenge, the device asks for
your face, fingerprint or screen lock, signs the challenge, and Barrels checks
the signature. There is nothing to type, nothing to steal from our database
that works elsewhere, and a fake website cannot use it, because the device
only signs for the real website address.

## Context

- Sign-in today is an emailed code, Google, or a password; staff add an
  authenticator app (TOTP) and recovery codes (ADR-0059, ADR-0070).
- Sign-in is already central: every app signs in on `auth.barrels.gd` and
  receives a handoff (ADR-0017). Authenticated surfaces stay on `*.barrels.gd`
  because session cookies cannot cross registrable domains
  (`docs/archive/weather-gd-golive.md`); `weather.gd` and `gaa.gd` are public faces
  with no sign-in (ADR-0079 treats `gaa.gd` as a later paid add-on).
- Production is `*.barrels.gd`, staging is `*.staging.barrels.gd`
  (`docs/infrastructure.md`).
- Passkey browser and platform support in Grenada is unmeasured (ADR-0059), so
  the email code stays.

## Decisions

### 1. Relying party ID: `barrels.gd`, ceremonies on `auth.barrels.gd`

- The relying party ID is the registrable domain `barrels.gd`. A passkey made
  on `auth.barrels.gd` works on any `*.barrels.gd` host, so a person makes one
  and it works for every app.
- Every ceremony (make, sign in) runs on the page at `auth.barrels.gd`. The
  API accepts one expected origin, `https://auth.barrels.gd`, by exact string
  match, and the list is never widened. Other apps never
  ask for a passkey themselves; they send the person to the auth site, as they
  do for every sign-in today. The account site's "Add a passkey" link goes to
  `auth.barrels.gd/passkeys/new` and returns. (Amended 27 Dec 2026, ADR-0086: the
  unlock of a locked staff app runs on that app's own page, for that session only.)
- Hosts not on `barrels.gd` (`weather.gd`, `gaa.gd` and any future
  organisation domain): **no Related Origin Requests.** These hosts have no
  sign-in of their own; a person who needs to sign in is redirected to
  `auth.barrels.gd`, which is the rule already. Related Origin Requests
  (`/.well-known/webauthn` on `barrels.gd` listing other origins) would add a
  second place that decides who may use our passkeys, uneven browser support (Firefox lacks it, to verify), and a limit on
  distinct labels, for no gain while sign-in is central.
  Revisit only if an app on a foreign domain must show the passkey sheet in
  its own page.
- The ID and origin come from settings: `barrels.gd` and
  `https://auth.barrels.gd` in production; `staging.barrels.gd` and
  `https://auth.staging.barrels.gd` on staging; `localhost` locally. Passkeys
  do not carry between environments, which is wanted.
- Consequence to accept: the ID can never change without making every passkey
  useless, so it is fixed in this record.

### 2. Discoverable credentials, conditional UI, attestation "none"

- Resident (discoverable) credentials required, so the person types no email.
- User verification **required**, checked again on the server (the UV flag).
- Attestation `none`: we do not need to know which device made the passkey,
  and asking for more adds privacy cost and prompts. We read the AAGUID only
  to show a friendly name (see decision 3).
- Algorithms: ES256 first, then RS256 (Windows Hello). No attachment
  restriction, so phones, laptops and security keys all work. Excluded
  credentials are sent on make, so one device does not make two.
- Sign-in: the email box carries `autocomplete="username webauthn"` and asks
  the browser for conditional mediation, so the passkey shows in the
  autofill list. A "Sign in with a passkey" button covers the case with no email
  typed. Started only when the browser reports autofill support
  (`browserSupportsWebAuthnAutofill`). Cancel, timeout or no passkey ends
  quietly on the email box. With scripts off, the email code form is exactly
  as today.
- Upgrade: after a code or Google sign-in, offer once to "Sign in faster next
  time with Face ID or fingerprint". "Not now" is remembered for 90 days in a
  cookie in that browser.

### 3. Data model: a separate table, owned by the auth module

Table `passkey_credential`, model in `src/auth` (a new `passkeys_models.py`;
auth owns the user and the session, and ADR-0077 keeps one owner per table).

| Column | Notes |
| --- | --- |
| `id` | uuid, primary key |
| `user_id` | foreign key to `user`, indexed |
| `credential_id` | bytes, unique; the public handle of the credential |
| `public_key` | bytes (COSE key) |
| `sign_count` | integer |
| `transports` | list of text, as the device reported |
| `backup_eligible`, `backup_state` | booleans from the authenticator flags; `backup_state` is updated at every sign-in |
| `aaguid` | uuid; `authenticator_name` is text resolved from a small bundled name list when known, else empty |
| `user_handle` | random 32 bytes, the same for all of one person's credentials; never the user id, email or username |
| `nickname` | text, 60 characters, default from the device ("Passkey on iPhone"); the person can rename it |
| `created_at`, `last_used_at` | timestamps |

- Removing deletes the row. Account deletion deletes the person's rows with the
  other credentials (`delete_user`); an email change leaves them.
- Sign-count rule: when either the stored or the new count is above zero and
  the new one is not higher, refuse the sign-in, **disable the credential**, write an audit row and send
  the notice (a possible copy); the person can remove it and make a new one.
  Disabling the credential also clears every stamp it gave, the same way
  removal does (`mfa_credential_id` and `step_up_credential_id` match).
  The check and the update happen in one transaction that locks the credential
  row (`SELECT ... FOR UPDATE`), so two assertions for one credential are
  decided one after the other, never together. One exception separates a late
  arrival from a clone: if the refused assertion's count is lower than the
  stored one and the stored count was written less than 30 seconds ago (two
  sign-ins in flight at once), only that sign-in is refused; the credential
  stays enabled, an audit row is written and the notice is sent. The exception
  is allowed once per stored write: the next refusal against the same stored
  count disables the credential. Any other non-increasing count
  disables the credential as above.
  The backup-eligible flag must be the same at sign-in as at make; a change is
  refused and audited like a clone. Many synced passkeys always report zero; that
  is accepted.
- Public keys and credential IDs are not secrets but are still kept out of
  logs (decision 8).

### 4. Challenges: Postgres `auth_challenge`, bound to the browser

- Use the existing `auth_challenge` table (hashed, purpose-bound, expiring,
  one-use, ADR-0059) with purposes `passkey_reg` and `passkey_auth`, five
  minutes. Not Redis: the challenge must be consumed exactly once, and
  production Redis is allowed to fail open for limits; a missing store must
  fail closed here. Not signed and stateless: a stateless challenge cannot be
  made single-use.
- Binding. The API returns the options and a random ceremony token. The auth
  site stores the token in an `__Host-` prefixed cookie (Secure, HttpOnly, SameSite=Lax, path `/`) for five
  minutes and
  sends it back with the browser's answer. The API stores only its hash and
  consumes it atomically (delete returning). A make ceremony is also bound to
  the signed-in user and session; a sign-in ceremony has no user until the
  signature checks out (discoverable credentials).
- The API checks the challenge, the origin, the RP ID hash, the user-verified
  flag and the signature through py_webauthn; any failure gives one generic
  400 and the challenge is spent.

### 5. Recovery and accounts without a passkey

- An email code always remains a way in. **Passkey-only accounts are not
  allowed for now:** no screen removes the email-code path, and removing the
  last passkey is always allowed for ordinary accounts because the code still
  works.
- Lost phone: sign in with an email code, remove the old passkey, add a new
  one. Synced passkeys (iCloud Keychain, Google Password Manager, Microsoft)
  follow the person to a new device.
- Staff keep their authenticator app and recovery codes (decision 6). Passwords
  stay as they are; a passkey does not replace or remove them.
- Plainly: because the email code stays, a passkey does not make an ordinary
  account phishing-resistant; an attacker who phishes the emailed code still
  gets in. Passkeys make sign-in faster and safer in daily use, not
  unbreakable. Staff are covered by decision 6.
- Revisit "passkey-only" once support is measured and the email-code path has a
  recovery story for a lost mailbox.

### 6. Staff two-step: a passkey with user verification counts, for staff but not superusers

- A passkey is two factors in one step: something you have (the device) and
  something you are or know (the face, fingerprint or screen lock, verified by
  the device). It resists phishing, which a TOTP code does not. NIST SP
  800-63B-4 (the syncable authenticator guidance is folded into it) accepts
  syncable passkeys at authentication assurance level 2; the sync account
  becomes part of the trust.
- **Privileged staff (not superusers):** a passkey sign-in with user
  verification satisfies the privileged two-step rule with no further code. The
  session records it: `mfa_verified_at` is set as for TOTP, and a new nullable
  `session.mfa_method` (`totp` or `passkey`) says how, carried through rotation
  like `mfa_verified_at`. A privileged person with a registered passkey counts
  as enrolled. After an email-code or Google sign-in they must pass a passkey
  assertion (or TOTP) as the second step, on the same failure budget as TOTP.
  That second-step ceremony is bound to the user who passed the code step
  (the challenge row carries that user id and is refused for anyone else), so a
  passkey of another account never completes it.
- **Superusers keep the authenticator app as their required factor.** One rule:
  a passkey never satisfies `require_superuser_mfa` or superuser step-up, and
  `has_authenticator` does not count passkeys for superusers (slice #3095 must
  not change that). Reason: a synced passkey in Google Password Manager plus
  Google sign-in can put both factors behind one Google account. A superuser
  may still register a passkey for convenient sign-in, but it is only a first
  factor for them.
- **Step-up (ADR-0070) across hosts.** Step-up needs a `barrels-admin`
  session, but the passkey ceremony runs only on `auth.barrels.gd`, and the
  allowed origin is never widened (exact match on `https://auth.barrels.gd`).
  Mechanism: the admin app sends the person to `auth.barrels.gd/step-up` with a
  single-use, five-minute step-up request id created by the admin session; the
  auth site runs the ceremony, the API verifies it and attaches a stamp to that
  request id; the admin app redeems the id once (bound to that session and
  user) and the API sets `step_up_verified_at` on the admin session. Recovery
  codes still never count. The ceremony side is bound too:
  - The asserted passkey must belong to the user of request R.
  - The auth-site session completing the ceremony must be that same user,
    ideally the account session the admin session was handed off from. A
    different signed-in user, or a signed-out browser, is refused.
  - The step-up page names the app and the action being approved.
  - The return address is stored when R is created and never read from the
    query.
  - A failed or abandoned ceremony uses up R; a new one needs a new request.
  - This reduces, but does not remove, the risk of a stolen admin session
    sending the link to the real person and having them approve it. The
    action-naming page is what lets the person refuse, and the five-minute
    single-use request limits the window. No control can fully close this path
    against someone holding only the admin session, because a secret kept in
    the browser that created R is also held by that attacker; the residual risk
    is accepted. Completing it in the attacker's own browser is refused by the
    user check above. Step-up by passkey applies to privileged staff that
  are not superusers (superusers use the authenticator app).
- A privileged account cannot remove its last second factor.

### 7. Fresh proof to add or remove, and notices

- Adding or removing a passkey needs proof from the last 10 minutes: the sign-in
  itself (a passkey, code or Google sign-in) or the inline "Confirm it's you"
  of #3083. A stale session gets the same stable 403 code as step-up, and the
  page asks inline, then retries. Renaming needs only the session.
- **Where two-step is required (privileged staff), the mailbox is not enough.**
  Adding or removing a passkey, and enrolling or removing an authenticator app,
  needs a session that has already passed two-step (`mfa_verified_at` set) as
  well as the fresh proof. A fresh code or Google sign-in alone is refused.
  This applies only once the account already has a second factor: a privileged
  person with none enrols the first one on a fresh sign-in, so nobody is locked
  out. The first passkey on a privileged account follows the first-authenticator
  rules of ADR-0059 (`totp_enrolment`, #952): an emailed code (a Google-only or
  password-only session is not enough), the person's other sessions ended, and
  an alert to the account holder's own email, as `totp_enrolment.py` sends
  (`schedule_authenticator_added_alert`). Enrolling the first passkey also
  issues the recovery codes, exactly as enrolling TOTP does today, so a
  passkey-only privileged account is never left without them. The
  recovery-code paths in `account_security.py` must therefore stop requiring
  TOTP: generation is tied to "has a second factor", and redemption works for
  a passkey-only account (slice #3095). A passkey counts as a second factor
  for this rule only for privileged staff who are not superusers. Superusers
  (TOTP required) and ordinary accounts, for whom a passkey is the first
  factor, do not count it, so their recovery codes still come from TOTP. The administrator reset in
  `docs/operations/privileged-mfa.md` is not built yet; until it is, recovery
  codes are the only recovery path, which is why the first passkey must issue
  them. A staff member whose only second factor was a lost passkey recovers with
  a recovery code, or an administrator reset that writes an audit entry; the
  email code alone never restores a privileged session.
- **Removing a passkey takes back what it granted.** The session records
  the credential that verified each stamp: `session.mfa_credential_id` for
  the two-step stamp and `session.step_up_credential_id` for the step-up stamp
  (written when the request is redeemed, from the credential the ceremony
  used), so "sessions it verified" is exact even when two passkeys supplied the
  two stamps. Removing a passkey clears every stamp whose credential column
  names it, and a session where either column names it loses both stamps.
  A pending step-up request carries the credential that verified it. Redemption
  refuses the request unless that credential is still active (not removed, not
  disabled), and removing or disabling a passkey also marks every unredeemed
  request it verified as used, so no stamp can name a passkey that is gone.
  Redemption checks the credential and writes the stamp in one transaction
  that holds the credential row lock (`FOR SHARE` or stronger), the same row
  removal and disabling lock `FOR UPDATE`. A removal either runs first, and
  redemption refuses, or waits for the stamp and then clears it.
  Those sessions lose their two-step and step-up stamps
  (as `disable_totp` clears `mfa_verified_at`), including
  `mfa_method="passkey"`. Passkeys join
  `app_service.revoke_access_material` and `_retire_unverified_password`
  (the account-squatter cleanup), which delete them.
- Each add and each remove queues a notice email through `account_notices`
  (new changes `passkey_added`, `passkey_removed`), whoever made them, with a
  "Secure your account" button to the account Security page. No detail beyond
  what happened. A sign-count refusal sends a notice too.

### 8. Rate limits, audit and Sentry

- Limits (`lockout.py`, per client address and per account, same fail-open
  caveat as the other mail-free limits, so the challenge store is the real
  guard): options 30 a minute per address; failed verifications 10 per
  hour per account (failures count per account, after a valid challenge and
  credential were found; a per-address failure limit was removed in #3138, so
  the route's own rate limit is the per-address guard); makes 10 per hour per
  account. The staff second step and step-up share the authenticator-code
  budget (`factor_lockout`).
- Audit rows (`audit_entry.action` is 20 characters or fewer):
  `passkey_added`, `passkey_removed`, `passkey_renamed`, `passkey_sign_in`,
  `passkey_failed`, `passkey_clone`. They carry the credential row id and
  nothing from the credential.
- Never in logs, Sentry events or audit rows: credential IDs, public keys,
  challenges, assertions, attestation objects, the user handle. Library
  errors are caught and logged by class only. ADR-0037 applies.

### 9. Testing

- API: py_webauthn's own test helpers and published vectors for happy paths;
  negative tests for wrong origin, wrong RP ID, replay, expiry, another
  browser's token, missing user verification, sign count going backwards and
  cross-account removal.
- End to end: Playwright with the Chrome DevTools Protocol virtual
  authenticator (`WebAuthn.addVirtualAuthenticator`, ctap2, internal,
  resident key, user verification), as one journey in the ADR-0081 layout.
  Real-device checks (iPhone, Android, Windows Hello) happen by hand on
  staging before launch and are noted on the pull request.

### 10. Rollout

- Behind a feature flag `passkeys` (`feature_flags` module, ADR-0020), off by
  default; with the flag off the routes answer 404 and the screens do not
  show. Staging first, then production for staff accounts, then everyone,
  each step on the owner's say-so. The anonymous sign-in routes cannot know the
  account before the assertion is verified, and the subjectless `require_flag`
  gate evaluates with no user, so it opens only for the `everyone` audience (or
  an environment). `FeatureFlagAudience` has no staff audience: it has only
  everyone, `organisation_ids`, `user_ids` (up to 500), percentage and
  environments. The pilot therefore uses two flags:
  - `passkeys` (environment audience) opens the routes and screens in an
    environment. Setting it to `everyone` in production before the pilot ends
    needs the owner's approval, because it ends the pilot's limit.
  - `passkeys_pilot` is checked with the resolved user after the assertion
    verifies, and on registration with the session user. "Staff" means the
    audience `organisation_ids` set to the Barrels organisation id, so every
    member of the Barrels organisation is in, and `user_ids` can add named
    people. A user outside it gets the same generic sign-in failure as a bad
    assertion, with no session and no hint that passkeys exist. When the pilot
    ends the owner sets `passkeys_pilot` to `everyone`.
  Success measure for the flag: share of
  passkey sign-ins that succeed first try, and the number of support cases.
- Slices ship in the order below; no slice turns the flag on.

## Evidence and sources

Checked 8 Dec 2026 from memory of the specifications; the items marked "to
verify" were not re-checked against current pages in this session.

- W3C, Web Authentication Level 3:
  https://www.w3.org/TR/webauthn-3/ (user verification, discoverable
  credentials, backup eligibility and state flags, sign count, attestation
  "none").
- passkeys.dev (FIDO Alliance and W3C community guidance):
  https://passkeys.dev/docs/ and the device support table at
  https://passkeys.dev/device-support/.
- web.dev, passkey form autofill (conditional UI):
  https://web.dev/articles/passkey-form-autofill.
- web.dev, Related Origin Requests:
  https://web.dev/articles/webauthn-related-origin-requests. Browser support
  (Chrome 128 and later, Safari 18 and later; Firefox lacks it) is **to verify**; we do
  not depend on it.
- py_webauthn: https://github.com/duo-labs/py_webauthn (docs and examples).
  Python 3.14 support is **to verify** in the dependency slice.
- SimpleWebAuthn: https://simplewebauthn.dev/docs/packages/browser.
- NIST SP 800-63B-4, Digital Identity Guidelines, Authentication and
  Authenticator Management (syncable authenticators folded in):
  https://pages.nist.gov/800-63-4/sp800-63b.html.

## Checks for the builders

- py_webauthn on Python 3.14, and that its `crossOrigin` check refuses
  cross-origin pages.
- The real client address reaches the rate limits through the auth site's
  server (as `X-Visitor-IP` does for mail limits), not the web host's address.
- `frame-ancestors 'none'` on the auth ceremony pages.

## Options rejected

- **A separate relying party per domain.** Several passkeys per person and a
  second ceremony page per domain; no benefit while sign-in is central.
- **Related Origin Requests now.** See decision 1.
- **Stateless signed challenges, or Redis challenges.** See decision 4.
- **Passkey-only accounts now.** See decision 5.
- **Attestation "direct" or "enterprise".** More data, more failures, no use
  yet; revisit if a contract needs only certified authenticators.
- **Storing the passkey on the `user` row.** A person has several; one row each
  lets us name, show and remove them.

## Consequences

- One passkey works across the Barrels apps; people tap once and are in.
- Staff gain a phishing-resistant second step without the authenticator app,
  with the trade-off that a synced passkey depends on the person's platform
  account.
- The relying party ID is permanent. Moving to a different registrable domain
  later would need Related Origin Requests or everyone making new passkeys.
- Two new dependencies and one new table; one new nullable session column.
- Email code, Google and password stay, so there is no new lock-out path.

## Slices

| # | Slice | Issue | Notes |
| --- | --- | --- | --- |
| 1 | This ADR | #3089 | Docs |
| 2 | Dependencies: `webauthn`, `@simplewebauthn/browser` | #3091 | First. Owner-merge: touches `pnpm-workspace.yaml`, the lockfile, `pyproject.toml` and `uv.lock` |
| 3 | API: model, migration, routes, client | #3092 | risk:high, security review |
| 4 | Auth site: sign-in with conditional UI, upgrade prompt | #3093 | risk:high |
| 5 | Account site: manage passkeys | #3094 | risk:high |
| 6 | Staff: a passkey satisfies two-step and step-up (not for superusers) | #3095 | risk:high |
| 7 | End-to-end journey with the virtual authenticator | #3096 | Fits ADR-0081 |

The flag stays off until the owner turns it on.
