# App session safeguards

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-11-16

Per-app settings on `AppDefinition` (`apps/api/fastapi/src/auth/apps.py`), from
ADR-0061. Moved here from `src/auth/AGENTS.md`, whose instruction chain is at the
Codex byte budget.

All three default off, so no existing app changes. Tests: `tests/auth/test_app_session_safeguards.py`
and `tests/auth/test_app_handoff.py`.

- **`max_idle_minutes`** (idle limit, #3630). `session_policy` takes the shorter of the
  policy idle timeout and this; it never lengthens one. Janitor and Shop Keeper: 240.
- **`max_session_hours`** (session cap). `sessions.create_session` sets
  `expires_at = min(normal expiry, signed_in_at + cap)` for every new session of the app.
  `rotate_session` carries `signed_in_at` through each refresh. `session.signed_in_at`
  (nullable, migration `authsessionsignedin20261116`) is the original sign-in; NULL rows
  fall back to `created_at`, so there is no backfill.
  - A handoff redeem counts from the account session's original sign-in
    (`source.signed_in_at or source.created_at`), so a handoff never restarts the cap.
    A handoff whose account session is already past the cap is refused with 401.
  - Refusal revokes the session. `sessions.app_refuses` decides, and
    `sessions.end_refused_session` revokes. Refresh (`/auth/sessions/refresh`) and the
    access-token exchange (`/auth/sessions/access-token`) both call it, so no token is
    minted from a refused session afterwards.
- **`require_authenticator`**. A person with `totp_enabled` false is refused, with
  `apps.authenticator_required_error`:
  - HTTP 403, with the sentence "Add an authenticator at account.barrels.gd/security to
    sign in to <app label>." in `detail` and the stable code `authenticator_required`
    in the body's `code` field. The code is not in the OpenAPI schema, which still
    documents only `detail`; the change is additive.
  - Sign-in (`app_service`): email code, password, Google and phone check it after the
    proof of identity and before any role grant, and `_session_response` checks it again
    (the backstop that covers handoff). A refused sign-in creates no session.
  - A brand-new address with a correct code is refused before the account is created,
    and the code is not spent. An unknown address and a known one get the same refusal,
    because the code proves the mailbox.
  - Handoff redeem refuses when the account session has `mfa_verified_at` null, with
    the sentence "Sign in on auth.barrels.gd with your authenticator, then open <app
    label> again." and the same code. Sign-in and authenticator setup live on the auth
    app (account only does single sign-on); when ADR-0057 moves security into the
    account app, change these sentences, their pinned tests and this page together.
  - Per request, `app_dependencies.user_for_app` refuses a token whose person has lost
    the authenticator (403, same code). Refresh revokes the session and refuses (401).
- **`privileged_members`**. Holders of the app's `app.<key>.access` follow the privileged
  enrolment rules through `privileged_mfa.is_enrolment_privileged` (`is_privileged` or
  such an app). `totp_enrolment` uses only this, so the first authenticator needs an
  emailed code (or a session opened by an emailed code in the last 10 minutes, ADR-0059
  rule 2). A successful enrolment ends the person's other sessions, and the email change
  is blocked until two-step is on. Sign-in enforcement (`require_privileged_mfa`),
  `mfa_rollout` and the sign-in-setup ceiling keep `is_privileged`, so a holder who is
  not privileged does not need an authenticator to use other apps.

## Role-based admission: `access_key` and `admits` (ADR-0070 step 5, #1655)

`AppDefinition.access_key` and `access_flag` (both default None) let a `superuser_only`
staff app also admit holders of one permission key while a feature flag is on. Only
`barrels-admin` sets them (`app.barrels-admin.access`, flag `admin-console-roles`).
`allows()` is gone; `await app.admits(session=, user=)` replaces it.

- **Rule.** A superuser is always admitted. Flag off, or no row: only superusers, the old
  rule, and no flag or role query runs for a superuser. Flag on: an active holder of the key
  through `access.effective_roles` (live assignments and plain links, so ended employment
  ends it) is admitted. `is_staff_eligible` (active, staff approval) is a separate check, run
  first, and still applies to a holder: a holder still awaiting staff approval
  (`registration_pending`) is refused with the usual staff approval message until approved
  (ADR-0059 rule 5 stays superuser-only).
- **Callers moved to `admits`:** `app_service._session_response` (every sign-in method and
  handoff redeem), `handoff_start`, `_uses_app` (the account app list), `join_account_app`,
  `sessions.exchange_session_for_access_token` and, new, `routers/login.py` refresh for staff
  apps that are `superuser_only` (a demoted superuser or a removed console role cannot rotate
  into a new session; the session is revoked).
- **Authenticator.** `AppDefinition.authenticator_required_of(user)` is `require_authenticator`
  or, for an app with `access_key`, any non-superuser. It replaces the plain field in
  `_require_app_authenticator` (sign-in backstop and early in `handoff_start`), the handoff
  redeem check on the account session's `mfa_verified_at` and `sessions.app_refuses`. This is
  mode-independent, so a holder with no authenticator is always refused with
  `authenticator_required`. `barrels-admin` does not set `require_authenticator=True` (the ADR's
  wording) because that would also refuse superusers with no authenticator while privileged MFA
  is `disabled`, a flag-off change.
- **Privileged MFA.** `app.barrels-admin.access` is in
  `privileged_mfa.PRIVILEGED_PERMISSION_KEYS`, so a holder is privileged for every token:
  an account-session token, an app session token and a token with no session
  (`POST /auth/token`) are all MFA-checked (a session that passed the factor check is
  needed; a token with no session is refused), because those tokens reach routes that check
  only a key (`billing.manage`, `audit.entries.read`, `user.read.all`). It follows
  `AUTH_PRIVILEGED_MFA_MODE` (enforce outside local) and applies whatever the flag says, so
  granting a console role ahead of the flip already makes the person privileged. A session of
  an app with an `access_key`, or a handoff to one (`target_app`), is also treated as
  privileged, which covers a person who has just lost the key. `is_privileged` reads the
  person's roles once for all keys. `privileged_members=True` on `barrels-admin` makes
  holders privileged for authenticator enrolment (emailed code, other sessions ended).
- **Step-up on role writes.** A superuser needs a recent step-up on the legacy role and
  role-assignment routes, on the admin console or the GMS portal session that sends the
  write (#4203). Only the admin console's own step-up is accepted when the write names a
  `console-*` role, a role that carries `app.barrels-admin.access`, or sets that key on a
  role (`step_up.require_step_up_for_console_roles`, called from the legacy
  `/auth/roles`, `/auth/role-assignments` and `/hr/setup/roles/{id}` handlers).
- **Flag cache.** Flag reads use the 30-second definition cache, so a flip takes up to 30
  seconds per API process. Existing access tokens stay valid until they expire; the next
  exchange or refresh refuses the session.
- **Turning the flag off.** It stops admission to `barrels-admin` (sign-in, exchange,
  refresh, Join) and ends console sessions. It does not remove key-based API access that
  holders already have on legacy routes: a holder keeps whatever their own keys open
  (`feature_flags.manage`, `audit.entries.read`, `billing.manage`) with any valid token that
  passes the MFA rule above, until the role link or assignment is removed. To take access
  away, remove the role, not only the flag.
- **Not changed.** `_can_join` (the console is never joinable), `superuser_only` as the flag-off
  path, the refusal text "Barrels staff only", and per-request staff checks (every console route
  still checks its own key or superuser, and step-up gates the writes).

Tests: `tests/auth/test_console_admission.py`.

Printix is switched on in `src/auth/apps.py` with `require_authenticator=True, privileged_members=True` (enrolment rules only; its sessions use the everyday lifetime, #3757) (tests:
`test_printix_*` in `tests/auth/test_app_session_safeguards.py`). Every other app keeps the
defaults.

## Account app tokens (ADR-0057, #2272)

account.barrels.gd calls the API with an access token scoped to the first-party `account`
app. Own-account routes admit it; every other app's token gets 401.

- `_account_session_user(..., allow_account_app=True)` (app list, join, leave) accepts the
  auth.barrels.gd account session and the `account` app session only. An inactive person
  is 401. Handoffs (`/auth/apps/{app}/handoff`) never pass the flag, so no app session can
  mint access to another app. The account app cannot leave `account` (403), and the app
  list hides it.
- `OwnAccountUser` / `RateLimitedOwnAccountUser`: profile and photo routes,
  `PATCH /auth/users/me`, `POST /auth/users/me/email-change/code`,
  `DELETE /auth/users/me` (delete my account; still refused for a superuser and while
  employed, and it needs a sign-in from the last 10 minutes: `recent_sign_in_required`) and `GET`/`PUT /notifications/preferences` (#2272 slice 4). For full tokens these
  keep every `CurrentUser` check (active, staff-approved, privileged MFA).
- `OwnAccountAnyUser` / `RateLimitedOwnAccountAnyUser`: `/auth/users/me` GET, the staff
  request, `/auth/access/me`, `/auth/users/me/security/sessions`, recovery codes,
  password, two-step setup, activate and disable, and the rewards `/me` routes. For full
  tokens they match `AccountUser`.
- `ConfirmIdentityUser` / `RateLimitedConfirmIdentityUser` (#3618): `GET /auth/users/me/security`,
  `POST /auth/users/me/confirm/code` and `POST /auth/users/me/confirm` only. Same eligibility
  as `OwnAccountAnyUser`, but `CONFIRM_IDENTITY_APPS = ("account", "bookings")` so a Bookings
  Studio session can confirm before saving payment settings; `OWN_ACCOUNT_APPS` stays
  `("account",)`. A bookings session reads a minimal `/security` (password and two-step
  flags, no sessions or counts).
- `OwnAccountUser` applies the privileged-MFA gate to the account-app token too (#2303).
  The handoff copies the sign-in session's MFA time, so staff who signed in with their
  authenticator pass and staff without one get 403, as with a full token.
  `OwnAccountAnyUser` keeps no gate, like `AccountUser`.

- Organisation screens (slice 3): `GET /organisations/mine` and
  `POST /organisations/invitations/accept` use `OwnAccountAnyUser` (same checks as
  `AccountUser` for a full token; membership is the person's own). The organisation rewards
  routes (`/rewards/programs`, `/rewards/redemptions/confirm`, every `/rewards/org/*`) use
  `require_org_app("rewards", ..., session_app="account")` and
  `org_or_key("rewards", ..., session_app="account")` (`rewards/dependencies.py`). The
  account token resolves through `resolve_org_caller` (active, eligible for `account`), then
  the unchanged `X-Barrels-Organisation` membership, role (member read, admin write) and
  `rewards` entitlement checks. There is no privileged-MFA gate on these, as for a full
  account token. A bookings, events or any other app's token is 401, also for a member of the
  organisation. An organisation API key (`bk_`) still takes its own path.

Tests: `tests/auth/test_account_app_session.py` refuses a bookings token and admits the
account token on every route above, and runs memberships, rewards reads and writes and the
venue code end to end with a real account-app token and an organisation header.

## Session lifetimes (#2915)

Owner decision, 27 Dec 2026 (ADR-0086): work sessions last 12 hours absolute with a
1-hour idle timeout, after which a staff app is locked, not signed out; ordinary account sessions 30 days absolute with a 14-day idle
timeout. `src/auth/session_policy.py` is the one place that applies them; the values
are `SESSION_PRIVILEGED_ABSOLUTE_HOURS`, `SESSION_PRIVILEGED_IDLE_MINUTES`,
`SESSION_EXPIRE_DAYS` and `SESSION_IDLE_DAYS`. An app's `max_session_hours` still
shortens the absolute lifetime.

- Privileged: the person (`privileged_mfa.is_privileged`: a superuser or a holder of a
  privileged permission) in any app, the auth.barrels.gd account session included, and
  staff-scope apps and CMS for everyone. Stamped on
  `session.privileged` at creation and raised by `sessions.sync_privilege` at the next
  exchange, refresh, cookie request or handoff after a role is gained. A refresh or
  handoff keeps the stamp of the session it replaces, so losing a role never lengthens it. An idle-expired
  privileged account session can no longer start a handoff or mint a token.
- Absolute: counted from `signed_in_at`, carried through refresh and handoff, so
  refreshing never extends it. Applied to rows issued earlier too (computed live).
- Idle: `last_used_at`, written by the server on each access-token exchange, refresh and
  (at most once a minute) cookie request, and for typing that a staff app reports to
  `/auth/sessions/state` (`active: true`). A client cannot choose the time.
- Shared: activity in one staff app also moves the other staff apps and the account
  session of the same sign-in (`sessions.share_activity`), found by their equal
  `signed_in_at`. It never moves a session that is already idle.
- Polling: on the exchange and cookie routes (refresh always counts as activity), a request sent with `X-Background-Request: 1` (the gaa-admin proxy sets it for the
  notification bell's unread count, from a server-side list, and the TAF desk sends it with
  the reads it makes by the clock) is checked but does not move the idle clock. The header can only shorten a session, so it cannot be abused.
- Bounds: absolute hours 1 to 24, idle minutes 1 to 240, days 1 to 90.
- Refusal: `is_session_active` is false; exchange, refresh, cookie routes and bearer
  tokens answer 401 with `code` `session_expired` or `session_idle`, and the session is
  revoked. An idle session of a staff app answers `session_locked` and is kept, and so is
  the idle account session of a privileged person (`session_idle`). A handoff into an app past its lifetime also ends the account session, so
  the person signs in again instead of looping.
- Gap: an account session (no app) used directly as a bearer on staff routes is
  bounded by the ordinary lifetime; staff web apps always use a handoff session.

Tests: `tests/auth/test_session_lifetimes.py`.

### Lock and unlock of staff apps

`src/auth/session_lock.py`, three routes, each called by the app's own server with the
session secret from its cookie (`packages/auth`, `sessionLockResponse`):

| Route | Does |
| --- | --- |
| `POST /auth/sessions/state` | Open or locked, the seconds to both limits, and what can unlock it. Reading is no activity; `active: true` is. |
| `POST /auth/sessions/unlock/options` | Starts the passkey ceremony, for a locked session only. |
| `POST /auth/sessions/unlock` | One proof: `password`, or `ceremony_token` with `credential`. |

- 401: the session is over, sign in in full. 404: not a staff app. 409 `other_account`:
  the page was opened for another account. 429: locked out.
- A wrong password counts on the sign-in lockout, a wrong passkey on the factor lockout.
  Both are written to the security record (`unlock_failed`, `session_unlocked`).
- The passkey challenge is bound to the person and the session, works once, and accepts
  the origin of that session's app only. Each session has its own, so one person can
  unlock two devices at the same time.
- An unlock and the other apps it opens are one transaction: all of them or none.
- `state` has a limit of 300 a minute and each unlock route of 30, for each session and
  not for each address: a staff app
  asks from its own server, so its address is shared by everybody at work.
- An unlock changes the idle clock only: not `signed_in_at`, not the authenticator or
  "Confirm it's you" stamps. A session revoked or over during the check stays so.
- `POST /auth/sessions/logout` of a staff app ends every session of the same sign-in
  (`sessions.end_sign_in`); of the account session, that session and the staff apps
  opened from it. `auth.barrels.gd` does this with the session a new sign-in replaces.
  Other devices keep theirs. "Your devices" in the account app ends a session of another
  device the same way.
- A read that nobody asked for is no activity: a timer sends `X-Background-Request: 1`,
  and GMS Admin does not read again by itself when the connection returns.

Tests: `tests/auth/test_session_lock.py`.
