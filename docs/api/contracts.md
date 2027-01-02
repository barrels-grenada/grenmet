# API Contracts

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2027-01-02

This guide documents the current FastAPI contract conventions. It complements the generated OpenAPI schema at `apps/api/fastapi/openapi.json` and the generated TypeScript client in `packages/api-client`.

## When to update this document

The full list of operations is generated in [routes.md](routes.md). Update this
document for behaviour and policy, and whenever you (the blast-radius check
enforces these and names the reason):

- Remove any endpoint (renaming a path parameter counts), or add a public,
  unauthenticated, webhook or unversioned endpoint
- Change the security schemes
- Change authentication requirements on an existing endpoint
- Make a breaking change, or change an endpoint this document already describes
- Change the error shape or add a new error category
- Change pagination defaults or response structure
- Add a webhook endpoint or change its verification behaviour

This document must stay in sync with the code. Do not mark a gap as resolved until the implementation exists.

[Keys and vehicles](fleet-reference.md) uses member permissions under
`/api/v1/fleet/org` and one phone request ID per organisation. A return requires
both `loan_id` and `custody_id`. Send the last `custody_id` for desk handovers,
losses and recoveries. The reference covers when older clients can omit it.
A release requires the current `block_id`. Stale key moves and releases return 409.
Key history (`fleetKeyHistory`) returns `KeyEventPublic` entries in which names,
company names and free-text remarks are always null.

Vehicle checks may include the last `release_id`. Omission means null, which
matches only a vehicle that has never been released. Checks for another release
stay in history and safety faults still block the vehicle. Key and vehicle
patches may include `seen` with the previous value of every field being changed.
Conflicting edits return 409. Without `seen`, the API applies the fields sent
without comparing them with the page.

[Airport tenancies](tenancies-reference.md) accepts an optional `revision` when
saving handover conditions (0 before the first save). A stale revision returns
409. Omitting it saves the full list without checking for intervening edits.
Confirmation and contact updates require a revision. Unit and company updates
may include the original record in `seen` to merge edits and reject conflicts
with 409. Without it, the update replaces the record. The `insured` field says
whether a tenancy is insured today. `GET /api/v1/tenancies/org/me` lists the
signed-in person's permissions.

## MBIA forecast verification

`GET /api/v1/forecast-verification/org/mbia` reads the score rows once for the
waiting count, daily rows, headline and Measures. Temperature errors use the
forecast and observation at their stored precision of one decimal place. The
daily `wind.required_hours` field defaults to 18 and gives the minimum number
of approved hours needed to score wind. `wind.observed_max_kt` can still show
the highest available reading when `wind.observed_hours` is below that minimum.
When `wind.window_complete` is false, the API returns the approved hour count so far.
Wind speed error and direction result are null until the window closes.
A weather model (`reference`, `ecmwf_reference`) is compared on the maximum only: its
`min_abs_error_c` and the minimum fields of its summary are null and `min_compared_days` is 0.

## Scoped HR account administration

`GET /api/v1/auth/users` calculates rows and counts from the caller's active employer and department `user.manage` assignments; per-ID reads and profile corrections use the same boundary. Global account creation, activation, credentials, app/platform privilege changes and deletion require a superuser. Since #3424 (D2) the account actions have their own keys, copied to every `user.manage` role: `user.accounts.create` (`POST /auth/users` and the account step of `POST /hr/org/staff`), `user.accounts.deactivate` (`is_active: false`), `user.roles.assign` (`/auth/role-assignments` and the delegation ceiling), `user.sign_in_setup.issue` (sign-in setup links) and `hr.departments.manage` (`POST`/`PATCH /hr/departments`); `user.manage` alone keeps listing, reading and name corrections. `POST /api/v1/auth/users` and `PATCH /api/v1/auth/users/{user_id}` never grant superuser status: `is_superuser: true` is refused with 403 (use a superuser invitation). `is_superuser: false` needs a superuser with an authenticator and a two-step sign-in, leaves one audit row, emails the other active superusers, and is refused with 409 when it would leave no active superuser. Deactivating the last active superuser (`is_active: false`) and `DELETE /api/v1/auth/users/{user_id}` are refused with 409 in the same way (#1481). `POST /api/v1/hr/setup/staff/{user_id}/offboard` needs `hr.setup.manage` but, for a superuser target, also a superuser caller with a two-step sign-in (403 otherwise, #1491); its last-superuser 409 uses generic wording, not the auth routes' text. Unplaced and personal accounts are excluded from departmental management.

**Editing a deleted account (#2906, #3457).** An account that was deleted (anonymised) cannot be edited: `PATCH /api/v1/auth/users/me`, `PATCH /api/v1/auth/users/me/profile`, `PATCH /api/v1/auth/users/{user_id}` and `PATCH /api/v1/hr/profile/me` answer 409 "That account has been deleted." and change nothing. Every edit takes the account row lock first (after the active superusers when a superuser would be deactivated or demoted), so an edit and a deletion never interleave; the HR save takes it even when it sends no name.

**Write-fuzz input limits (#4156 to #4161).** Bad input answers 4xx, never 500. `POST /api/v1/auth/roles` and `/auth/admin/roles` (also `PATCH`) bound `name` to 100 and `description` to 500 characters; `POST /api/v1/auth/permissions` bounds `key` to 120, `action`, `entity` and `access` to 50 and `description` to 500; `POST`/`PUT /api/v1/hr/rosters/public-holidays` bound `name` to 150, `country_code` to 3 and `source` to 200. NUL is refused in all of them. Over the limit is 422. The limits are enforced by a validator (`bounded_text`), not published as `maxLength`, so the OpenAPI request schema is unchanged and the oasdiff check sees no break. `PATCH /api/v1/auth/users/me`, `PATCH /api/v1/auth/admin/roles/{role_id}` and the `roster_preferences` of `PATCH /api/v1/hr/profile/me` treat an explicit `null` for a required field as "unchanged". `PUT /api/v1/hr/rosters/organisations/{organisation_id}/rule-set` answers 404 for an unknown organisation.

`GET /api/v1/auth/roles` permits scoped managers to list only canonical ordinary roles eligible for delegation. On `/auth/roles`, role definition reads by ID and all definition mutations remain superuser-only, and the mutations need a recent step-up on the admin console or GMS portal session that sends them (403 `step_up_required`, see Step-up below). `GET /api/v1/auth/permissions` and `/{permission_id}` need `auth.permissions.read` (elevated global key, same rules as below, #3424 slice 3). `POST /api/v1/auth/permissions` needs `auth.permissions.create` (elevated global key; a superuser holds it, no default role does; a non-superuser holder needs an MFA session, #3424 B3) and an admin console (`barrels-admin`) session that stepped up recently (ADR-0070 section 3, #2368); otherwise 403, with `code="step_up_required"` on an admin console session. Role assignment create/update/revoke permits managers to grant `staff` with `SELF` scope to another employee in scope, bounded by canonical permissions and the issuer's active authority. Explicit managerial and special-duty appointments require a superuser.

**Confirm it's you (#3083).** `POST /api/v1/auth/users/me/confirm` takes `{password?, email_code?, code?}` and stamps the request's own session (`identity_confirmed_at`, the confirm stamp the account checks read, valid for `AUTH_STEP_UP_MAX_AGE_MINUTES` and answered as `expires_at`; it also writes the ADR-0070 `step_up_verified_at` with no passkey named, which never satisfies an admin step-up on an account with no authenticator) without signing anyone out. Turning two-step on clears every confirm stamp of the account, and the step-up stamp a confirmation wrote, so a proof made without the new factor no longer counts (#3679). A password account sends its password; an account with none sends `email_code` from `POST /auth/users/me/confirm/code` (single use, sign-in mailbox cooldown and hourly cap); an account with two-step on also sends an authenticator `code` (recovery codes are refused). Wrong proofs count on the sign-in and factor lockouts (429 when locked, 5 a minute per account). `DELETE /auth/users/me` accepts a fresh stamp in place of a sign-in under ten minutes old; the 403 `recent_sign_in_required` body is unchanged. A fresh sign-in or stamp (same 403) is also required by `PATCH /auth/users/me` when it changes the email, `PATCH /auth/users/me/password`, `POST /auth/users/me/security/2fa/setup` and `POST /auth/users/me/email-change/code`. `POST .../2fa/disable` and `POST /auth/users/me/security/recovery-codes` need the confirm stamp itself (a recent sign-in alone gets the same 403; a passkey stamp does not count) or, instead of it, the full proof in the body: the password and an authenticator or recovery code (`code` sent; an account with no password also sends `email_code`, the code from `POST /auth/users/me/security/2fa/code`, on both routes), so someone who signed in with a recovery code after losing the app can still turn two-step off or replace the codes. Their old proofs are optional and still checked when sent: `password`, `code` and `email_code` (disable answers 422 for a password or emailed code with no authenticator code), `current_password` (password change). A password or email change keeps the requesting session signed in and ends every other one; `PATCH /auth/users/me/password` answers 400 for an account with no password. It answers 409 "Your password was changed meanwhile. Sign in again." when the password changed between the current-password check and the save (during the breach check); nothing is saved. **New email:** `POST /auth/users/me/email-change/code` takes `{email}` and mails a 6-digit code to that NEW address (the reply is the same for an address another account uses; nothing is sent then). `PATCH /auth/users/me` with a different `email` needs that code as `email_code` (400 `email_change_proof_required` without it, 400 for a wrong, expired or used code, 409 if the address was taken meanwhile); the old address stays the sign-in and reset address until then, the proven address is marked verified and the old address is told. Sends and changes share 10 attempts an hour per account (429). The per-mailbox code cooldown and hourly cap answer the same 200 as a sent code and send nothing, so they say nothing about a mailbox. A completed change deletes the account's other pending email-change codes. `current_password` is no longer read for an email change. Studio sessions (#3618): an `app="bookings"` token may call `GET /auth/users/me/security`, `POST /auth/users/me/confirm/code` and `POST /auth/users/me/confirm` (`CONFIRM_IDENTITY_APPS`) and no other own-account route; `GET /auth/users/me/security` then returns only `has_password`, `totp_enabled` and `email_verified` (empty `sessions`, zero counts, no google or role flags).

**Download your data (#2921, #2732).** `POST /api/v1/auth/users/me/export` takes an optional `{format: "json" | "html"}` (`json` when left out) and answers the file as an attachment (`Content-Disposition: attachment`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`); the body is `PersonalExportFile` for `json` (`{format_version, made_at, about_this_file, sections: [{key, title, note, rows}], not_included: [{what, why, ask}]}`, `rows` being plain values whose fields differ per section), or one plain page for `html`. Uploads, access keys, a business's staff list and the payments themselves are the organisation's own records and are not in it, nor are bookings and business records that are not linked to the account. Rows found through an address or a business's contact record are stricter still: no contact form, data request or request form (lost property, assistance and the like), no work order, inspection, fleet or tenancy record, no visitor pass, no incident report, safety case or hazard register (the person's own pass requests are in, with the reason given, which the applicant reads with the request), no staff bus record (its own database is not read yet), no note, name or reason typed with a booking, no name, phone or address of a business's record, only the names of confirmed mailing lists, and bookings, waiting lists and consents only from the latest link or merge of the contact on (after a claim that is the contact's first link, unlink or merge row, all of them, never the typed text; a contact with no date for the link gives none). The file says so, as it does for employer records. The 403 for an old sign-in speaks of downloading, not of deleting. The person's own sign-in, as the profile routes accept it: a token limited to another app is refused, an ordinary sign-in is not; a staff account that needs two-step sign-in gets the usual 403 (`mfa_enrolment_required` in `detail` when it has none); 403 `recent_sign_in_required` unless the session was signed in to in the last 10 minutes or confirmed it's you (as `DELETE /auth/users/me`); 404 for a deleted account; 429 with `Retry-After` for a sixth download in 24 hours. One audit line per download (`personal_export`: actor, time, format) and one security notice by mail to the account's address, without content. Sections are added by domains (`Domain.personal_data`) and empty ones are left out, so a client reads sections by `key` and never expects a fixed list.

**Terms agreement (#3419).** `GET /api/v1/auth/terms/current` is public (60 a minute, `no-store`) and answers the two versions in force, `{terms_version, privacy_version}`; the API is the only source of versions. Sign-up and sign-in start (`POST /auth/email-code/start`, `POST /auth/google/start`) take them back as optional `terms_version` and `privacy_version`. A new account needs a version this API has published (current or past): anything else, or nothing, is a 400 and no account is made. A returning account signs in with or without them. A version is recorded only after the second factor passed. `GET` and `POST /auth/users/me/terms` report and record the signed-in account's agreement (409 when the versions posted are not the current ones); an account with no row or an older version is sent to the Agree screen.

**Continue link and newsletter (#3976).** `POST /api/v1/auth/email-code/start` also takes `browser_nonce` and `newsletter_opt_in`; with a nonce the mail carries a Continue link. `POST /api/v1/auth/email-code/link` `{token, browser_nonce?, totp_code?}` finishes the sign-in like `/email-code/verify` (400 for a wrong, used or expired link; 403 `other_device` from another device, nothing spent; 10 a minute). `POST /api/v1/auth/newsletter/subscribe` (public, 5 a minute, Turnstile while configured) takes `{email, turnstile_token?}` and always answers 200 "Check your email"; the mail is a newsletter confirmation. `POST /api/v1/auth/newsletter/confirm/preview` `{token}` (20 a minute) returns `{email}` and changes nothing (a mail scanner opening the link subscribes nobody); `POST /api/v1/auth/newsletter/confirm` `{token}` (10 a minute, one use, 24 hours) subscribes the address to `barrels` and returns `{email}`; it opens no session and makes no account. `GET`/`PUT /api/v1/auth/users/me/newsletter` read and switch the account's own `barrels` newsletter (verified email only). See `docs/api/auth-decisions.md`.

**Restore a deleted account (#5140, switch `account-restore`).** While the switch is on, `DELETE /api/v1/auth/users/me` closes the account and its answer gains `restorable_until` (null when it was wiped at once, as with the switch off). `GET /auth/users/me/deletion-terms` answers `{restore_days}`; sent back as `restore_days` with the deletion it is a promise: 409, and nothing is deleted, when it is another number by now (0 included; leave it out to compare nothing). Four public routes work for an account that is closed: `POST /auth/closed-account/code` `{email}` (5 a minute, the same 200 for every address), `/check` `{email, code, totp_code?}` (400 `second_step_required` when the authenticator is needed, the code stays usable; 200 `{proof, restorable_until}`), then `/restore` `{proof, closed_by_someone_else?}` or `/wipe` `{proof}`. A proof works once, for ten minutes, and signs nobody in; 409 when the account can no longer be restored. A sign-in that proves who asks (password, Google) for a closed account is a 403 with `code: account_closed` and `restorable_until`. Administrators read `closed_until` and `closure_id` on `UserPublic` (null unless the owner closed the account), and `PATCH /auth/users/{id}` takes `remove_authenticator` together with `is_active: true` on such an account (admin console step-up; 409 on any other). `is_active: true` on such an account needs `restore_closure_id`: 409 without it, or when that closing has ended.

**Two-step setup in one step (#3084).** `POST /api/v1/auth/users/me/security/2fa/activate` answers `{enabled, recovery_codes}`: a correct code enables two-step and returns eight recovery codes, shown once and stored only as hashes (a wrong code returns none, and counts on the factor lockout as before). A session under ten minutes old on an ordinary account is also marked two-step verified. A privileged account keeps the emailed code unless its session was opened by an emailed code under ten minutes ago (ADR-0059 rules 2 and 4).

**Step-up (ADR-0070 step 2).** `POST /api/v1/auth/sessions/me/step-up` takes `{"code": "<authenticator code>", "action"?: "view_pay" | "other_admin"}` (#4247: a stamp that names an action opens only the checks of that action, the whole-organisation pay reads being `view_pay`; a passkey step-up stores `view_pay` or, for every other action, `other_admin`; without `action` the stamp stays session-wide) on a `barrels-admin` session, or on an `hr` or `gaa-admin` session (#3934: Barrels HR and the GMS portal read the whole organisation's pay with it, and Barrels HR gives and ends role assignments with it, except console roles; the stamp is that session's own and never opens the console), or on an `ops` session (#5225: its stamp opens the Janitor access writes and nothing else, `include_ops`), that already passed two-step sign-in and answers `{step_up_verified_at, expires_at}`. Recovery codes are refused (400 or 422); wrong codes count on the sign-in factor lockout (429 when locked). Each success and failure is audited (`step_up`, `step_up_failed`). For `AUTH_STEP_UP_MAX_AGE_MINUTES` (default 10) after that, these superuser actions are allowed; otherwise they answer 403 with body `{"detail": ..., "code": "step_up_required"}`: feature flag create, change and delete; superuser invitation create and revoke; `POST /organisations/admin/api-keys/{id}/revoke`; site create and update that set a Turnstile secret; `POST /payments/admin/payouts` (global key `payments.payouts.create`, held by superusers; another holder needs an MFA session and a step-up too; the admin reads under `/payments/admin` need `payments.admin.read`); the platform fee route; WiPay live approval; the access rule (ADR-0070, 2 Dec 2026): `PUT /organisations/{id}/apps/{key}`, `PATCH /organisations/{id}` when it sends `status`, `POST /organisations/{id}/verify` and `/unverify`, the member writes under `/organisations/{id}/admin/members`, the two Scanner member-access writes (`PUT /printix/admin/organisations/{id}/members/{membership}/access`, `POST /printix/admin/organisations/{id}/members`), and organiser approval (`POST /admin/moderation/organisers/{id}/approve`, which a holder of the global key `events.organisers.approve` also reaches with an MFA session and a fresh step-up, as does a holder of `app_waitlists.app_open.send` for the app-open send; superusers hold both; `PATCH /events/moderation/organisers/{id}`); also `POST /printix/admin/events` when it sends an `organisation_id`, `POST /printix/admin/events/{id}/pairings` and `POST /printix/admin/events/{id}/organisation`, and, for a superuser, `PATCH /auth/users/{id}` beyond names and titles and `DELETE /auth/users/{id}` (delegated `user.manage` holders are not asked on the user routes, except to set `cms_access`; the GMS portal's own session steps up with its own code (`gaa-admin`, #4203) for a `PATCH` that sends nothing but `is_active`, `cms_access` and names; any other field and `DELETE` need a real step-up on a console session). Plain organisation edits (name, slug, kind), organisation create and organiser rejection stay ungated. Role definition writes (`/auth/roles` POST, PATCH, DELETE; `PUT /hr/setup/roles/{id}`) and role assignment create, update and revoke ask only superusers (assignments also accept the Barrels HR session's own code; definition writes do not). A delegated non-superuser manager (`user.manage`) is never asked. A superuser on the GMS portal's own session (`gaa-admin`) is no longer exempt (#4203): it needs a fresh step-up on that session for role, role-assignment and permission-set writes and for a `PATCH` with no fields beyond `is_active`, `cms_access` and names; `DELETE` always needs a real step-up on a console session, and so does a `PATCH` that sets `is_active: true` on an inactive account holding a console role or being a superuser (assignment or plain link; deactivation leaves them in place, #3453); a superuser on any other app's session or a sid-less token gets 403 `step_up_required`. Clients show a code form, call the step-up route, then repeat the action themselves.

Role assignment responses include `authority_assignment_id` (null for explicit grants) and `is_effective`, which list/get calculate from live authority and expiry. Revoking authority disables its dependent grants immediately. See [department authority](../hr/department-authority.md) for scope and audit rules.

`GET /api/v1/auth/access/me` returns the compatible, default-empty
`all_scope_permission_keys` projection alongside `permission_keys` and the
explicit `is_superuser` bypass. Only permissions from live `ALL` assignments and
never-scoped legacy roles enter the projection; department/SELF authority cannot
borrow the scope of another role, and expired/revoked authority cannot fall back
to its legacy role link. This field does not remove any organisation boundary or
permission-specific rule. The compatible, default-empty `global_permission_keys`
projection includes only preserved never-scoped legacy authority; canonical
department-manager appointments require live scoped grants and cannot enter it.
Shared HR shift and public-holiday definitions require this global authority
for their own key (`roster.shift_types.manage`, `roster.holidays.manage`,
`roster.holidays.remove`; #3424) or a superuser for writes; organisation `ALL`,
department and SELF grants cannot mutate definitions shared by other employers.

## HR payroll inputs (slice 1, added 31 Oct 2026)

`/api/v1/hr/payroll/*` produces pay-input **quantities** (hours and counts) per
pay period and employee for GAA's payroll of record, HrPlus. No rate, amount,
tax, NIS or bank field exists in any request, response or export.

- Catalogue and setup: `GET items`, `GET|POST calendars`, `GET profiles`,
  `PUT profiles/{user_id}`, `GET department-settings`,
  `PUT department-settings/{department_id}`. A new organisation's `items` list is
  empty; GAA's items are seeded `PROVISIONAL` with a `source_reference`.
  Each pay profile returns `calendar_override_reason` only to organisation-wide
  `hr.payroll.read.amounts` holders (free text stays with them, as pay-line
  reasons do); for anyone else it is `null`. The list response's
  `calendar_override_reason_visible` says which case the caller is in.
  Gate (N3): organisation-wide `hr.payroll.read.amounts` only, stricter than the
  gate for pay-line reasons, which is organisation-wide prepare, approve or
  export. Holding it in one department, or in another organisation, is not
  enough (tests: `tests/hr/test_payroll_override_reason.py`).
  Saving (`PUT profiles/{user_id}`): a caller without that key who omits the
  reason keeps the stored one (they cannot clear it). A caller without that key
  who sends a new reason replaces the stored one (N2). That change is audited and
  its value masked in `/audit/payroll_settings/{organisation_id}` unless the
  reader holds `audit.view_sensitive`. The Employment Act rule for an hourly-paid
  person on a calendar longer than fortnightly counts only a reason sent in that
  request: a stored reason never satisfies it, so such a caller gets 409 without
  one of their own (tests cover both stored and absent).
- Calendars are `MONTHLY` or `FORTNIGHTLY` (`anchor_date` required; periods
  start a whole number of fortnights from it and run 14 days). Without a
  `frequency`, GAA calendars are fortnightly and others monthly.
- Periods: `GET|POST periods`, `GET periods/{period_id}` (quantity totals and
  `allowed_actions`; never money), `GET|POST periods/{period_id}/lines`,
  `DELETE periods/{period_id}/lines/{line_id}` (manual lines, open periods only).
- Lifecycle: `POST computation` (idempotent), `POST submission` (starts the
  `PAYROLL_RUN` workflow), `POST approval` and `POST return` (second person only),
  `POST export.csv` (`text/csv`), `POST closure`.
  The body of `submission` may be left out; `warning_version` in it says which warnings
  the preparer confirmed. `approval` and `return` take an optional `workflow_instance_id`,
  the submission that the reviewer saw.
- Access: keys `hr.payroll.read.department`, `.prepare`, `.approve`, `.export`,
  granted to no default role. Prepare, approve and export need organisation-wide
  scope; approve and export also need an MFA-verified session (403 otherwise). A
  period outside the caller's payroll access is 404. Generic workflow action and
  instance-create routes refuse `pay_period` entities.
- Separation of duty: whoever submitted a period, added any line to it, has
  their own pay in it, or changed a pay profile or shift-worker default it relies
  on cannot approve or return it (403); nobody adds pay lines for themselves or
  edits their own pay profile. Hand-entered overtime band lines that duplicate
  bands the roster now computes stop a recompute (409) until removed. Payroll responses send `Cache-Control: no-store`.
  Payroll change history (`/audit/pay_period/...`, `/audit/payroll_settings/...`)
  needs organisation-wide prepare or approve; department scope never reads it.
- `WorkflowType` gains `PAYROLL_RUN` (additive; clients should render unknown
  types generically).
- Overtime band items (`method: OVERTIME_BAND`) take band hours from the roster
  rules engine (#890); `overtime_bands_available` is true. Manual band lines are
  refused (400) where the employee's department computes bands.

### Payroll gross pay (slice 2)

- `GET periods/{period_id}/amounts` returns per-line `amount_minor` (XCD cents,
  rounded half-up per line), the hourly rate and multiplier used, and per-employee
  gross. It needs organisation-wide `hr.payroll.read.amounts`. `PayLinePublic` and
  every quantity route never carry money fields.
- `GET|POST rates` (dated multipliers or fixed amounts per pay item) and
  `GET|POST basic-pay` (dated monthly salary or hourly rate). Reads need
  `hr.payroll.read.amounts` or `hr.payroll.rates.manage`. Writes need
  organisation-wide `hr.payroll.rates.manage` and an MFA-verified session, and
  nobody sets their own basic pay. An hourly-paid person on a calendar longer than
  fortnightly needs `calendar_override_reason` (409 otherwise).
- Unpriced lines (no rate, or no basic pay on file) have `amount_minor: null`,
  never 0.
- No quantity route carries money; only `periods/{period_id}/amounts` does.
- New rates are always `PROVISIONAL` (`rule_state` is not accepted on create).
  Basic-pay and rate history (`/audit/payroll_money/{organisation_id}`) needs
  organisation-wide `hr.payroll.read.amounts` and records no money values.

### Payroll deductions (slice 3)

- `GET statutory-tables` lists dated income tax tables (allowance and bands),
  social insurance schemes (rates, monthly and weekly ceilings; a fortnight is the
  weekly ceiling x 2 unless set) and deduction types. `POST tax-tables`,
  `social-insurance-schemes`, `deduction-types` and `employee-deductions`, and
  `PUT statutory-tables/{kind}/{table_id}/state`, need organisation-wide
  `hr.payroll.rates.manage` and an MFA-verified session. Tables cannot be edited,
  only confirmed (`PROVISIONAL`, `OWNER_CONFIRMED`, `CONFIRMED`).
- Tables are always created `PROVISIONAL` (`rule_state` is not accepted on create);
  overlapping dates for the same organisation and code are refused (409).
  Confirming needs organisation-wide `hr.payroll.tables.confirm` (granted to no
  role) and MFA, never by the table's creator; `confirmed_by_user_id`,
  `confirmed_at` and `confirmation_note` record it and the source note is kept.
  Every table response also carries `created_by_name` and `confirmed_by_name`:
  the first and last name of that user, or null when no user is linked. They are
  additive display fields for the same readers; no other personal detail is sent.
  The rule state is snapshotted onto deduction lines when a period computes.
- Tax bands: every band except the last needs a width above zero, and the last
  band has none. The rule is checked when a table is created and again when it
  is confirmed (`OWNER_CONFIRMED` or `CONFIRMED`), so a table stored before the
  rule cannot be confirmed with a missing width. A breach is a 400 whose message
  says which band: its number, or the last band.
- Deduction types follow the same gate as tax tables and schemes: created
  `PROVISIONAL`, confirmed by someone else with `hr.payroll.tables.confirm`, and
  an unconfirmed type blocks issue. `requires_authorisation` is not settable on
  create (always true). Anyone who may confirm tables may read them, but not
  each person's enrolments (`GET employee-deductions` needs
  `hr.payroll.read.amounts` or `hr.payroll.rates.manage`). Creators
  and confirmers of any table or type a period uses cannot approve it for issue.
- `POST periods/{period_id}/table-state-refresh` (organisation-wide
  `hr.payroll.approve` and `hr.payroll.read.amounts`, MFA, not the preparer or quantities approver) copies the
  current state of each table onto an approved period's deduction lines (no figure
  changes; audited) so a period approved while a table was provisional can be
  issued after the table is confirmed. Refused once issued.
- A deduction that needs authorisation is taken only after HR records the signed
  document reference and the employee confirms it at
  `POST me/deductions/{deduction_id}/confirmation` (`hr.payroll.read.self`);
  `GET me/deductions` lists them.
- `GET periods/{period_id}/pay-summary` (organisation-wide `hr.payroll.read.amounts`)
  previews gross, deductions, employer contributions and net per employee, with
  `provisional_figures`, `label: "Provisional figures"` and `blocking_tables`.
- `POST periods/{period_id}/issue-approval` needs organisation-wide
  `hr.payroll.approve` and `hr.payroll.read.amounts` and MFA. It is refused (403)
  to the period's preparer or approver, a creator or confirmer of a table it used,
  and anyone who set a rate, basic pay or deduction in force in the period; and
  (409) while a table used was PROVISIONAL when computed, a line is unpriced, or
  net pay would go below zero (`shortfall_minor`).

**Step-up on organisation-wide pay reads (#3934, owner 16 Dec 2026).** `GET periods/{id}/amounts`,
`periods/{id}/pay-summary`, `rates`, `basic-pay`, `statutory-tables`, `employee-deductions`,
`periods/{id}/payslips` and another person's `payslips/{id}/pdf` answer 403 `code="step_up_required"`
to a holder of the key without a fresh step-up (checked after the permission, so a person without
the key is refused as before). Own payslips and `me/deductions` need two-step sign-in only.
Changing pay asks for the same (`view_pay`) step-up: `POST rates`, `basic-pay`, `tax-tables`,
`social-insurance-schemes`, `deduction-types`, `employee-deductions`, `periods/{id}/issue-approval` and
`periods/{id}/table-state-refresh`, and `PUT statutory-tables/{kind}/{id}/state` and `export-settings`.

### Payroll payslips and files (slice 4)

- Approving a period for issue creates one payslip per paid employee: a frozen
  JSON snapshot (earnings, gross, each deduction, net, employer contributions)
  with its SHA-256. Payslips are append-only.
- `GET me/payslips` (needs `hr.payroll.read.self`, granted to no role),
  `GET periods/{period_id}/payslips` (organisation-wide `hr.payroll.read.amounts`),
  `GET payslips/{payslip_id}/pdf` (own with `read.self`, or `read.amounts`;
  WeasyPrint from the snapshot after the hash check; `X-Payslip-SHA256` header).
- Every payslip route needs a session verified with two-step verification; the
  PDF route is rate limited per signed-in user (20 a minute; 429). It uses the shared `pdf_response` helper (private, no-store, nosniff). A payslip's
  hash is an HMAC under a dedicated key from `PAYSLIP_HMAC_KEYS` (the key id is
  stored on the payslip, so rotation keeps old payslips valid), checked before a
  PDF, bank file or GL journal is produced (409 on a mismatch or a key id that is
  no longer configured). With no key configured, issue approval is refused (409). Payslip change history records the id,
  period and hash only, never the snapshot or net pay.
- `POST periods/{period_id}/bank-transfer.csv` and `gl-journal.csv` need
  organisation-wide `hr.payroll.export`, MFA and an issue-approved period; both are
  audited. Bank account numbers are not stored: that column reads `NOT STORED`.
  `GET|PUT export-settings` configures bank columns and GL account codes.

## Base URLs

| Environment | API base URL                     |
| ----------- | -------------------------------- |
| Local       | `http://localhost:8000`          |
| Staging     | `https://api.staging.barrels.gd` |
| Production  | `https://api.barrels.gd`         |

Versioned FastAPI routes use `/api/v1`. Public CAP feed routes use `/api/cap`.

## Email delivery webhook

`POST /api/v1/webhooks/resend` is a provider callback excluded from OpenAPI and
the generated browser client. Outside local development it requires a configured
Resend signing secret and valid Svix headers. Verification accepts only `v1`
HMAC signatures over the original bytes, supports multiple rotation signatures,
and rejects timestamps outside the five-minute tolerance. Invalid credentials or
signatures return 401; signed invalid JSON, invalid encoding or malformed event
envelopes return 400. Valid events return `{"received": true}`. Delivery events
are logged. `email.bounced` with `bounce.type` `Permanent` and `email.complained`
add the address to `email_suppression` (idempotent on replay); complaints also
unsubscribe it from every mailing list. Non-transactional outbox mail skips
suppressed addresses; transactional mail does not.

## Public forms

**Reports without sign-in (#1878, additive).** `GET /api/v1/cases/public/report-places/{code}`
(`casesPublicReportPlaceInfo`, 60 a minute per visitor) answers the organisation and place
names, whether a name and contact are required, whether a photo is taken, and
`contact_kept_months` (how long a name and contact are kept after the report is
sorted, or after it was sent while nobody has sorted it; the report stores it when it is
saved). The page must say, before anything is sent: "We do not store who you are unless you
tell us." (never "nobody can know who you are"); "A bot check by Cloudflare runs on this page
and sees your internet address."; and "We remove your name and contact N months after we
have dealt with your report, or N months after you sent it if nobody has by then. Your words
and photo stay until staff remove them." The
first sentence is about the report only; the second is why it promises no more.
`POST /api/v1/cases/public/report-places/{code}/reports` (`casesPublicReportSend`) takes a
multipart form (`words`, `where`, `when`, `anonymous`, `name`, `contact`, `photo` (a file,
`Blob` in the client), `turnstile_token`, a **required** `submission_id`, and an optional
`contact_kept_months`, 1 to 60: the number the form showed; the report keeps the smaller of it
and the setting). A repeat of the same id with the same content at the same place is answered
the same and saved once; the same id with another content passes the bot check and the limits
and is then a 409; another photo, or a photo added or left out, is another content. It answers 202 `{received: true}` and nothing else. A code no place can
have is the same 404 as an unknown one and counts for the limit. The
length of the request is required (411) and bounded (413). A photo may be 10 MiB at most. Each address may try 20 a minute
before the bot check, and 60 an hour counting only what passed it (429). The number of reports
a place has saved never refuses one: the 61st in a clock hour rings one bell for the people
who sort. A photo that cannot be stored is a 503 and nothing is saved. Every reason the form is unavailable (unknown code, place off,
reports off, suspended organisation, programme not held) is the same 404. Neither route
looks at who is signed in. Staff routes under `/api/v1/cases/org/{programme}`: hazards,
controls, hazard classes, `report-places`, `report-settings` and `reports` (list, read,
`/contact`, `/sort`); keys `<programme>.hazards.*`, `.report_places.manage` and
`.reports.read|sort|delete|contact` (`.contact` is grant-only: owners and admins hold it
only by a grant). `POST .../reports/{id}/erase` (`casesEraseReport`, key `.reports.delete`)
removes the words, name, contact and photo at once with a reason, closes a waiting report, and
clears the copy in a case already made from it while that text is still what sorting wrote;
the answer holds only `id`, `words_removed_at`, `status`, `case_id`, `case_reference` and
`case_text_removed` (null without a case, false when the case text is no longer what sorting
wrote: it stays, so look at it). A second removal is a 409 and a storage failure a 503.

Anonymous, rate-limited (per IP) endpoints back public site forms. They
never read existing data and return a fixed acknowledgement. Since PF1
(ADR-0025 N1/N2), forms name an organisation-owned **public site** in the path.
The site row (`org.public_site`) holds the inbox, the origin and the Turnstile
policy (`inherit`, `off`, or `enforce` with the site's own encrypted secret).
`GET /api/v1/organisations/public/sites/{site_key}` (`organisationsGetPublicSite`)
returns what a site needs to render its forms (name, accepted forms, Turnstile
site key), never a secret. Superusers manage sites through
`/api/v1/organisations/admin/sites` (listing needs `organisations.platform.read`,
create and update `organisations.sites.manage`; superusers hold both). The other
organisation control-plane routes (`POST /api/v1/organisations`, `PATCH
/api/v1/organisations/{organisation_id}`, verify, unverify, apps) need
`organisations.platform.manage` and the reads `organisations.platform.read`;
member writes under `/{organisation_id}/admin/members` stay superuser-only; organisation admins read theirs through
`GET /api/v1/organisations/org/sites`.

- `POST /api/v1/contact/public/{site_key}/messages`
  (`contactSendSiteContactMessage`) and `POST /api/v1/subscriptions/public/{site_key}`
  (`subscriptionsSubscribeToSite`) are the site-keyed forms. Both return 404 for an
  unknown site, a suspended owner, or a form the site does not accept.

- Staff tickets (additive, #5245): twelve routes under `/api/v1/staff-tickets`, for employed
  staff only and 404 while the release switch `ops-tickets` is off. See the
  [staff tickets reference](./staff-tickets-reference.md). A message carries the `kind`
  its page showed, and answers 409 when the ticket went to another team since.
- Public requests (additive, #1892): `GET /api/v1/requests/public/{site_key}/forms`,
  `POST /api/v1/requests/public/{site_key}/requests` and `POST /api/v1/requests/public/{site_key}/status`,
  with the staff inbox under `/api/v1/requests/org/`. Sending answers 503 with `Retry-After`
  when too many people send at once. A stored request still answers its reference to the same
  `request_key` after the form closes or a date in it passes. `start` (`SeenForm`) and `unmatch`
  (`FoundItemUnmatch`) take an optional body with what the page showed; without one nothing is
  compared. Routes, keys and states: [requests reference](./requests-reference.md).
  The export and erase routes need an account session with two-step sign-in.
  No route of this group was released before `request_key` and `retention_days` became
  required and a found item's `description` could be null, so no caller has to change.

- "Now open" mail for a launched app (additive, #2495): `POST /api/v1/subscriptions/admin/app-open/{app_id}`
  (`subscriptionsSendAppOpen`, body `{dry_run}` default true, 200 `{app_id, dry_run, to_send, already_sent, suppressed, queued}`).
  Needs `app_waitlists.app_open.send` (every superuser holds it) and a step-up (ADR-0070). Mails each confirmed, unsuppressed address on the app's notify list once, through the
  worker's outbox drain. 409 while the app is not in `LAUNCHED_APPS`, and 409 while a send for that app is still queued. Every call is audited.
- Notify me when a coming-soon app opens (additive, #2475): `POST /api/v1/subscriptions/public/apps/{app_id}/notify`
  (`subscriptionsNotifyWhenAppOpens`, body `{email, turnstile_token}`, 202 with the same reply for every address).
  Only ids the catalogue marks `soon` are accepted; a live, hidden or unknown id gets 404. Each app has its own
  double opt-in list `app-open-<app_id>` on the store's (`barrels`) Turnstile policy. Refused ids and the list
  of soon ids are kept in step with `packages/ui/src/lib/app-status.ts` by `scripts/guardrails/app-waitlist-parity.test.mjs`.

- `POST /api/v1/subscriptions` (`subscriptionsSubscribe`, **deprecated**; use the site route): double opt-in sign-up
  for a list key (`signal`, `barrels`, `gms-alerts`, `gms-newsletter`); the reply is identical for every address state. Notify-me keys (`app-open-*`) are refused
  with the same 422 as an unknown list; use the app notify route (#3215).
  `GET /subscriptions/confirm` takes a signed `token` and 303-redirects to the list's site.
- Unsubscribe (additive, ADR-0052): `GET /subscriptions/unsubscribe?token=` (`subscriptionsUnsubscribe`)
  **no longer changes anything**; it 303-redirects to `GET /subscriptions/unsubscribe/confirm?token=`
  (`subscriptionsUnsubscribeConfirmPage`, HTML naming the list and a button). The button, and the
  one-click `List-Unsubscribe-Post` target, is `POST /subscriptions/unsubscribe?token=`
  (`subscriptionsStopSubscription`, HTML result, 400 for an invalid token). Mail scanners that open
  links therefore cannot unsubscribe anyone. The POST stops **only the list named in that mail**.
- Subscriber preferences (additive, ADR-0052): `GET /subscriptions/preferences?token=`
  (`subscriptionsGetPreferences`) returns `{lists: [{list_key, list_name}]}`, the lists the address
  behind the signed mail token is confirmed on. `POST /subscriptions/preferences/unsubscribe`
  (`subscriptionsUnsubscribeOneList`, body `{token, list_key}`) stops one of them and returns what is
  left. An invalid, expired or unknown token gets the same 400. Never changes another address.
- Confirmation expiry (additive, ADR-0052): an expired confirm link redirects with `result=expired`
  (the site says to sign up again). Unconfirmed rows are purged once their link has lapsed
  (`SUBSCRIPTIONS_CONFIRM_TTL_DAYS`, default 7).
- Climate newsletter staff test (additive, ADR-0052): `POST /api/v1/subscriptions/admin/newsletter/test`
  (`subscriptionsSendNewsletterTest`, body `{email}`, 202, needs `newsletter.send_test`). Queues one
  test copy to an address that has confirmed `gms-newsletter`; 409 otherwise. Nothing goes to other
  subscribers.
- `GET /api/v1/push/vapid-public-key` (`pushVapidPublicKey`), `POST` and
  `DELETE /api/v1/push/subscriptions` (`pushSubscribe`, `pushUnsubscribe`):
  browser Web Push for the `gms-alerts` list. Endpoints must belong to a known
  push service; `enabled: false` / 503 until the `WEBPUSH_*` keys are set.
- `POST /api/v1/contact/messages` (`contactSendContactMessage`, **deprecated**; use the site route): stores a
  website message and emails it to the inbox of its `site` (`mbia` by default,
  or `barrels`). `turnstile_token` is verified when `TURNSTILE_ENABLED` (400 "Verification failed").
- `POST /api/v1/contact/me/data-requests` (`contactSendMyDataRequest`): GMS
  climate data request from a signed-in account or a GMS site (`weather`)
  session (structured fields, required `consent`; name and email are the
  account's, not the body's; 401 signed out). Emails `GMS_DATA_REQUEST_RECIPIENT`
  and confirms to the requester.
- `POST /api/v1/contact/data-requests` (`contactSendDataRequest`, **deprecated**;
  use the `me` route): the anonymous form (hidden `website` honeypot,
  Turnstile). Deleted once no caller is left.
- `POST /api/v1/feedback` (`feedbackSendPageFeedback`): anonymous "Was this page
  helpful?" answer (`site`, `page_path`, `helpful`, optional `comment` up to
  1000 characters); 10/min per IP; stores no personal data.

## Content distribution (social posting)

- `POST /api/v1/content-distribution/internal/posts` (CMS hook, additive): body
  is camelCase (`collection`, `slug`, `url`, `title`, `summary`, `captions`,
  `platforms`, `publishAt`, `imageUrl`). `slug` may have `/` segments (for example
  `stories/2026/10/title`); `publishAt` may be null or missing, which means now.
  Authenticated by the `X-CMS-Secret` header
  against `CMS_DISTRIBUTION_SECRET` (503 unset, 401 wrong). 202 with one outcome per
  platform. Idempotent per collection, slug and platform; refuses official warnings,
  a link or image on a host that is not in the approved lists (`SOCIAL_LINK_HOSTS`,
  `SOCIAL_IMAGE_HOSTS`; an empty list refuses every post), and posts missing an image
  (Instagram) or caption, all with 422. Machine-authenticated,
  so no `require_permission`.
- `GET /api/v1/content-distribution/admin/posts` (staff, `cms.article.social.manage`):
  one row per post and platform with `status` (`pending`, `scheduled`, `posted`,
  `dry_run_sent`, `skipped`, `failed`, `dead`), `external_id`, `reason` (why a dry run
  or skip), `error` (why it failed), `attempts` and `automated`, filterable by `slug`
  and `collection`. Adding `posted` and `skipped` to `status` was flagged as a warning
  by the breaking-change check (not a break): clients that switch on `status` need them.
- Live posting to Facebook and Instagram runs only when the feature flag
  `social-live-posting` is on and the Meta settings are present; otherwise the worker
  records a dry run. Owner checklist: `docs/operations/social-live-posting.md`.
  Domain notes: `apps/api/fastapi/src/content_distribution/AGENTS.md`.

See [integration readiness](../operations/integration-readiness.md) for matching
environment endpoints and provider setup. Changes to this hidden callback's
implementation do not alter generated client types; changing its registration,
signature or schema exposure still invokes the contract companion gate.

## Events: uncategorised listings (added 15 Nov 2026, #810)

An organiser may clear a listing's category. On `POST /events/manage/listings`
and `PUT /events/manage/listings/{listing_id}`, `category` is now optional:
left out, it keeps the current value (none on create); an explicit `null`
clears it and, unless `category_slug` or `subcategory_slug` is sent too, the
catalogue category as well. Real values are still checked (422).

Breaking for readers: `category` on `ListingCard`, `ListingDetail` and
`ManagedListing` (in `GET /events/listings`, `GET /events/listings/{slug}`,
`GET /events/groups/{slug}` upcoming, `GET /events/me/plans` and
`GET /events/manage`) can now be `null`. The only consumer, `apps/web/events`,
is updated in the same change and shows "Uncategorised". Uncategorised
listings appear in unfiltered discovery and search, never match the
`category` or `category_slug` filters and are not counted in
`GET /events/public/categories`.

## Events: Scan volunteer link (added 15 Dec 2026, #4003)

`POST /events/scan-volunteer/open` has no account session by design: the proof is
the invite secret in header `X-Scan-Invite` plus a random device id (16 to 128
characters) in `X-Scan-Device`. A missing header is 401; the first device binds the
link, another device is 403; an unknown, expired, revoked or ended link is one 410;
60 requests a minute per address. It returns the job, the event title, the access end
and a per-invite verification key. Organisers make and revoke links with
`POST /events/org/events/{listing_id}/scan-jobs/{job_id}/volunteer-invites` (201,
the secret is shown once) and
`POST /events/org/events/{listing_id}/scan-volunteer-invites/{invite_id}/revoke`,
both under the door key. All three are new, so nothing breaks.

## Public flight board

`GET /api/v1/flights/board?airport=TGPY&board=arrivals|departures`
(`flightsGetFlightBoard`) is anonymous and rate-limited (60/min per IP). It
returns Redis-cached OpenSky "recent movements" (`rows` with callsign,
`time` seen, `other_airport_icao`), `source`, `fetched_at` and `is_sample`
(always false). `available` is false when `FLIGHTS_OPENSKY_ENABLED` is off
(the default) or nothing is cached; clients must show their own labelled
sample then. Data is previous-day-or-earlier and research-licensed; see
`docs/strategy/integration-opportunities.md`.

`GET /api/v1/environment/marine?point=` and `GET /api/v1/environment/air?point=`
(`point` is one of `st-georges`, `grenada-east`, `grenada-south`, `carriacou`)
are anonymous and rate-limited (60/min per IP). They return stored Copernicus
Marine (waves, swell, sea surface temperature) and CAMS (UV index, dust AOD)
forecast series with `latest`, `provenance` (`source`, `issued_at`,
`fetched_at`, `status: external`), `attribution`, `stale` and
`is_gms_product: false`. `available` is false when credentials are unset or
nothing has been fetched; clients must show an unavailable state, never sample
data. Responses carry `Cache-Control` with `s-maxage` for Cloudflare. See
`apps/api/fastapi/src/environmental/AGENTS.md`.

`GET /api/v1/environment/public/climate-daily?point=&days=` (#2425; `point` required,
`days` 1 to 366, default 30) is anonymous and rate-limited (60/min per IP). It
returns the newest stored NASA POWER days for the point, oldest first
(`date`, `precipitation_mm`, `solar_kwh_m2`; a missing value is null), with
`provenance` (`status: external`), the NASA LaRC POWER credit in `attribution`
(clients must show it), `stale` (over 48 h since the last fetch) and
`is_gms_product: false`. It is a grid-cell estimate, not a station record.
`available` is false while `NASA_POWER_ENABLED` is off or nothing is stored.
Cached for Cloudflare (`s-maxage` 6 h).

`GET /api/v1/environment/public/earthquakes?days=&min_magnitude=&limit=` (#2430;
`days` 1 to 365, default 30; `min_magnitude` default 4.0, never below the stored 4.0;
`limit` 1 to 200, default 50) is anonymous and rate-limited (60/min per IP). It
returns the stored USGS earthquakes within 500 km of Grenada, newest first
(`id`, `time`, `magnitude`, `place`, `lat`, `lon`, `depth_km`, `distance_km`,
`url`, `tsunami`), with `provenance` (`status: external`), the USGS credit in
`attribution` (clients must show it), `stale` (over 3 h since the last fetch) and
`is_gms_product: false`. Never a replacement for official warnings; `tsunami` is
the USGS flag, not a warning. `available` is false while `USGS_QUAKES_ENABLED` is
off or no fetch has succeeded yet; a quiet window after a fresh fetch is `available: true` with an empty list. Cached for Cloudflare (`s-maxage` 5 min).

`GET /api/v1/environment/public/natural-events?days=&category=&limit=` (#2430;
`days` 1 to 365, default 30; `category` optional EONET category id such as
`volcanoes`, `wildfires` or `severeStorms`; `limit` 1 to 200, default 50) is
anonymous and rate-limited (60/min per IP). It returns the stored NASA EONET events
within 1000 km of Grenada, newest first (`id`, `title`, `category`,
`category_title`, `time`, `lat`, `lon`, `distance_km`, `closed_at`,
`magnitude_value`, `magnitude_unit`, `source_id`, `url`), with `provenance`
(`status: external`), the NASA credit in `attribution` (clients must show it),
`stale` (over 8 h since the last fetch) and `is_gms_product: false`. Never a
replacement for official warnings. `available` is false while `EONET_ENABLED` is
off or no fetch has succeeded yet; a quiet window after a fresh fetch is
`available: true` with an empty list. Cached for Cloudflare (`s-maxage` 10 min).

`GET /api/v1/environment/public/space-weather?hours=&limit=` (#2430; `hours` 1 to
168, default 24; `limit` 1 to 100, default 20) is anonymous and rate-limited (60/min
per IP). It returns the stored NOAA SWPC scales, each `{scale 0 to 5, text}` or null:
`geomagnetic` (G), `solar_radiation` (S) and `radio_blackout` (R), with `observed_at`,
and the SWPC alerts issued in the window (`id`, `product_id`, `issued_at`, `headline`,
`message`), newest first, plus `provenance` (`status: external`), the NOAA credit in
`attribution` and `source_url` (clients must show both), `stale` (over 1 h since the
last fetch) and `is_gms_product: false`. Never a replacement for official warnings.
`available` is false while `SWPC_ENABLED` is off or no fetch has succeeded yet; a
fresh fetch with no recent alerts is `available: true` with an empty list. Cached for
Cloudflare (`s-maxage` 2 min).

`GET /api/v1/almanac/public/astronomy?location=&from=&to=` (`location` is `mbia`
or `lauriston`; `from`/`to` are Grenada local dates, inclusive, at most 366 days)
and `GET /api/v1/almanac/public/tides?station=&from=&to=` (`station` is `pric`)
are anonymous and rate-limited (60/min per IP). They read the stored almanac
tables: sunrise, sunset, civil dawn and dusk, moonrise and moonset in UTC with
Grenada local times, the moon phase name per day, and the principal phases in
range plus the nearest either side (astronomy); predicted high and low tides in
metres relative to provisional MLLW (tides). The tides response always carries a
"predicted, not for navigation" `note`. Responses carry `Cache-Control` for a day.
See `apps/api/fastapi/src/almanac/AGENTS.md` and
`docs/operations/almanac-and-tides.md`.

## Model guidance (gmsdash)

`GET /api/v1/models/meteogram?point=&model=` returns a stored point series
(ECMWF IFS open data, ECMWF AIFS, NOAA GFS) with run time, units, attribution
(ECMWF CC-BY-4.0; GFS public domain) and the disclaimer "Raw model guidance, not
an official GMS forecast." `GET /models/catalogue` lists points and models.
Access: a member of an organisation entitled to the `gmsdash` app (header
`X-Barrels-Organisation`, `gmsdash` app token or account token), or GMS staff
with `gmsdash.guidance.view` (no organisation header). A non-member gets 404, a
member of a non-entitled organisation 403. Organisation owners and admins
request access with `POST /models/access-requests`; staff with
`gmsdash.access.review` list them (`GET /models/access-requests`) and decide
(`POST /models/access-requests/{id}/decision`), which enables the `gmsdash`
entitlement; a superuser who approves needs a fresh step-up (403
`step_up_required`). `GET /models/organisations` and `GET /models/access` support the
gmsdash app. Ingestion is off unless `MODELS_GUIDANCE_ENABLED`. See
`apps/api/fastapi/src/models_guidance/AGENTS.md`.

### GMS Pro reads (added 19 Dec 2026, #4449, #4459)

Three narrow reads share one gate, `src.gmspro.access.GmsProReader` (same access
as above; no `org`-zone key): `GET /api/v1/aviationmet/gmspro/tafs/latest`,
`GET /api/v1/eregister/gmspro/metar/latest` and `GET /api/v1/cap/gmspro/warnings`.
The TAF read returns the TAF or AMD in force at each aerodrome (since #4768: one issued
ahead appears when it begins, and an aerodrome whose TAF was cancelled has none).
The METAR read returns `{ metar: null | { icao, raw_text, observed_at, wind,
visibility_m, ceiling_ft, ceiling_unknown, flight_category } }` for TGPY: the newest
accepted observation with a METAR, flight category from NWS/AWC thresholds.
`ceiling_unknown` (additive, 24 Dec 2026) is true when a height (`BKN///`,
`VV///`) or an amount (`///015`, unless it is above a stated ceiling) was not observed,
when a group in the place of the cloud cannot be read (`BKN0I5`), or when the report has
no cloud group; `ceiling_ft` null means
no ceiling only when it is false. When it is true the category is IFR (read it as IFR or
worse), LIFR or null, never VFR or MVFR. The warnings read
returns `{ data: GmsProWarning[] }`: published public CAP alerts not yet expired.
Both are additive and carry no staff fields. The OpenAPI security-scheme entry
`HTTPBearer` only moved position.

## Public aerodrome weather and AI summary (additive, 19 Dec 2026)

`GET /api/v1/aviationmet/public/aerodrome-weather` (`aviationmetPublicAerodromeWeather`) is anonymous
and limited to 600 a minute per IP (429). It returns the current TGPY `taf` and `metar` as issued
(`text`, `reported_at`, `valid_until`; either may be null) and `summary` (`headline`, `now`,
`next_hours`, `hazards`, `generated_at`) with `summary_status` (`off`, `pending`, `ready`, `unavailable`). The route never waits for the model: `pending` means the summary is queued for the worker. `summary` is null unless the flag `aviationmet-plain-summary`
is on and `AVIATIONMET_ANTHROPIC_API_KEY` is set, and never present for a missing or expired report. A client
always shows the official reports with it and the label "Plain-language summary written by AI from
the official report. For flight planning use the official TAF/METAR." `Cache-Control: public,
max-age=60`. See `docs/api/aviationmet-reference.md` and `docs/operations/aviation-plain-summary.md`.

## Public weather products

`GET /api/v1/wxproducts/public/products` is anonymous. Optional `kind` filters
morning, midday, evening, outlook, marine-forecast (daily 05:00 Marine Forecast), climate-bulletin (monthly, issued on the 15th; figures come from `eregister/public/month-summary`), cyclone, marine, flood, thunderstorm, wind,
heat, dust, coastal, or tsunami products. An omitted or empty filter lists all kinds.

Success is `{ "products": [...] }`, including an empty list when nothing is current.
Each snapshot has `id`, `revision`, `publishedAt`, `kind`, and `values` (string values).
Drafts, actor details and revision history are never selected. Products are ordered
by descending stored `values.issuedAt`. Invalid kinds return 400;
unconfigured/unavailable storage returns 503. Errors use `{ "error": "..." }`.
Responses use `Cache-Control: no-store`.

Publication must have occurred, issue/validity start must be reached, and validity
end is exclusive. Form timestamps use Grenada UTC−04:00. Morning (07:00) and
midday (12:00) forecasts expire the next day at 07:00; evening (18:00) forecasts
expire at 07:00 five days after the issue date, covering tonight plus four days.
Forecast boundaries are derived from the issue date, matching the existing editor.
Other product kinds use their explicit issue and validity fields.

`GET /api/v1/wxproducts/public/products/{id}` (added 30 Sep 2026) is the anonymous
read behind editorial links (CMS desk posts and report write-ups). It returns
the same snapshot fields plus `current` (boolean). Unlike the feed, it stays
readable after the validity window ends; `current` is then false. A republished
product returns its newest revision. Withdrawn, unpublished, future-dated or
unknown IDs return 404, a malformed ID returns 422, and unavailable storage
returns 503. Errors use `{ "error": "..." }`, with `Cache-Control: no-store`.

`GET /api/v1/wxproducts/public/products/{id}/pdf` (added 11 Nov 2026, #1197) is
the anonymous PDF of that product's published revision: the same archival sheet
staff download, served `inline` with a human, dated file name and `Cache-Control:
private, no-store`. It stays available after the product expires, and the rendered sheet is reused
(in memory, the 32 most recent) for repeat requests of the same revision. Withdrawn,
unpublished or unknown IDs return 404 and unavailable storage 503
(`{ "error": "..." }`). The GMS website serves it at
`/weather/issued/{id}/pdf` (a pass-through route).

`GET /api/v1/wxproducts/public/issued-products?limit=20` (added 11 Nov 2026, 1 to
50) lists the most recently published products, newest publication first,
current or expired, as `IssuedProducts` (`products`: the detail shape with
`current`). Future-dated and withdrawn snapshots are excluded in SQL, so they
never take a place in the limit. The GMS website renders it as RSS at
`/weather/issued/feed.xml`, one item per product, linking its permanent page and
PDF.

GMS Admin's existing `/api/public/products` forwards anonymously to this FastAPI
route using its configured `AUTH_API_URL` and `AUTH_API_V1_STR`. The GMS website's
URL and response shape are unchanged. FastAPI needs `WXPRODUCTS_DATABASE_URL`
pointing to the existing separate weather database before this forwarding route
can serve products. FastAPI owns authored-product writes and migrations in the separate weather database.
Weather models use isolated metadata and never enter the main database migration
history. Weather editor requests now use browser HTTP calls through runtime same-origin rewrites (`/_backend/weather/*`). FastAPI accepts either the existing bearer token or the opaque session cookie on private weather endpoints. An explicitly supplied invalid Authorization header never falls back to cookies.

`GET /api/v1/auth/browser/session` validates the session cookie and returns `{userId, csrfToken}` with `Cache-Control: no-store`. It never returns the session secret or a bearer token. Cookie-authenticated weather mutations require `X-CSRF-Token`, bound to that session; a supplied Origin must match FastAPI's configured CORS origins. Session expiry/revocation and live account restrictions are checked on every request. Other domains remain bearer-only. Login, session rotation, logout and cross-domain SSO are unchanged in this slice. Hono is deferred.

### Marine Forecast and Climate Bulletin

Two product kinds were added in PR #1029 (merged). Both use the existing public
list above, the authoring routes of `src/wxproducts` and the same
`kind` filter, so no new route exists: `kind=marine-forecast` and
`kind=climate-bulletin` select them. Values are strings like every other product.
`src/baseline/product_access.py` lists both kinds for the organisation product
access check, and the generated client enums and Zod schemas include them.

For the Climate Bulletin editor, `GET /eregister/org/season-summary?month=YYYY-MM`
returns accepted register coverage and suggested values for MBIA. This is a
staff-only read governed by Climate Bulletin grade access and
`wxproducts.products.draft`. See [the eRegister climate reference](eregister-reference.md#climate-indices).

**Marine Forecast** (`marine-forecast`, title "Marine Forecast"). Daily, issued at
05:00 Grenada time. On save, FastAPI sets `area` to "Waters of Grenada, Carriacou
and Petite Martinique", forces `issuedAt` and `validFrom` to 05:00 on the issue
date, `validTo` to 05:00 the next day and `validity` to "05:00 today to 05:00
tomorrow". Fields: `issuedAt`, `validFrom`, `validTo`, `validity`, `area`,
`forecaster`, `synopsis`, wind (`windDirFrom`, `windDirTo`, `windSpeedMin`,
`windSpeedMax`, `windGust`, `wind`), sea (`seaStateFrom`, `seaStateTo`,
`waveHeightMin`, `waveHeightMax`, `seaState`), swell (`swellDir`, `swellPeriod`,
`swellHeight`), `advisories` and `outlook`. Like the land forecasts it may be
published ahead of its issue time ("Issue time cannot be in the future" does not
apply), and it imports the CAP alerts and GMS bulletins in force: on save and
preview FastAPI stores them as a JSON snapshot in `advisories` (the same path as
the morning, midday and evening forecasts), so forecasters do not type impact,
alert or small craft text. The earlier `smallCraft` and `smallCraftNotes` fields
were removed. A write that still carries them (the desk posts stored values back)
has them ignored, not rejected: the new revision never stores them, while
revisions already saved keep them and print them read-only as "Small craft (as
recorded)". Any other unknown key is still refused ("Unknown product field"). A
saved revision that never captured advisories prints "Alerts were not captured
for this revision" instead of "No warning in force at ...".
Entry and display use mph for wind and feet for waves and swell; storage stays
in knots and metres. The PDF (`GET /wxproducts/products/{id}/revisions/{revision}/pdf`,
and the draft preview) has a marine sheet: synopsis, winds, seas, alerts and
advisories in force, and outlook. A kind with no sheet layout answers 422 with
the detail "No PDF layout exists for product kind ..."; the route's documented
422 stays the generic validation-error shape (no separate schema is declared).

**Climate Bulletin** (`climate-bulletin`, title "Grenada National Climate Bulletin" on the
PDF). Monthly, issued on the 15th, reviewing the month before. `month` is
`YYYY-MM`; when empty it defaults to the month before the issue date, and a month
later than that is rejected ("Month reviewed: cannot be later than the month before
the issue date"; a malformed value gets "enter the month as YYYY-MM"). On save
`validFrom` is the issue time, `validTo` is 23:59 on the day before the next 15th
after issue, and `validity` is "Until the next monthly bulletin".

Fields follow the owner's example bulletins (issues 08 to 10, 2026). Header:
`volume`, `issue`, `month` (month reviewed), `contacts` (one per line). Text:
`enso`, `sst`, `precipOutlook`, `tempMeanOutlook`, `droughtOutlook`. SPI rows
`spi1`, `spi3`, `spi6`, `spi12` take one of the eleven categories from
"Exceptionally Dry" to "Exceptionally Wet". Numbers: `pet` (mm/day) and
`petRatio`; ranges as `<name>Min` and `<name>Max` for `precipRange`, `wetDays`,
`wetSpells`, `extremeSpells` (an empty or zero minimum prints "Up to"),
`tempMaxRange` and `tempMinRange`; each of `wetDays`, `wetSpells` and
`extremeSpells` also has `<name>Outlook` and `<name>Implication` text, and
`tempMaxOutlook` and `tempMinOutlook` carry the daytime and night-time outlook.
Looking back at Point Salines: for each of `verifyRainfall`, `verifyWetDays`,
`verifyWetSpell`, `verifyTmax` and `verifyTmin`, `<row>Outlook`, `<row>RangeMin`,
`<row>RangeMax` and `<row>Observed` (typed for now; observations will come from the
eRegister, issue #991). Optional parts: `heatStress` and `extremeHeat` turn the
temperature block into a table (the earlier issues printed two paragraphs
instead); the eight `impact*` sector rows and `generalImplications` give the
sector table or free text (publishing needs at least one); `triviaAnswer` and
`triviaQuestion`. A range whose "from" exceeds its "to" is refused. The SPI
period labels, the three-month outlook season (issued October: OND) and the
looking-back period are derived from `month` and the issue date and are not
stored. The intro, disclaimer and closing statement are fixed template text.
Typed numbers are bounds-checked (evapotranspiration 0 to 20 mm/day, demand/supply
ratio 0 to 100, counts and rainfall 0 to 10000, temperatures 10 to 45 degC; a
non-number gets "enter a number"). The first version of the kind (`summary`,
`rainfallComment`, `temperatureComment`, `notableEvents`, `outlook`) is gone: a
write that still carries those keys has them ignored (as for the Marine
Forecast), and revisions already saved with them still render, under "Earlier
format" on the PDF and the public pages. `contacts` is an ordinary public field
like the others: whatever is typed there (the printed bulletin lists staff
emails) appears on the public issued page and in the public products API. The
placeholder-wording check ("example") skips the long free-text fields and the
advisories snapshot. The PDF is two pages; the draft preview
(`POST /wxproducts/products/preview/pdf`) answers with `X-Sheet-Pages` and, when
the sheet runs past two pages, `X-Sheet-Warning`, which the editor shows beside
the preview. The precipitation and mean temperature
maps are not stored (no image attachment exists for these products yet), so the
sheet shows a labelled placeholder where each belongs.

The **figures** for the month reviewed (rainfall, rain days, heavy-rain days,
longest dry spell and maximum and minimum temperature) are not stored in the product: the GMS monthly climate page and
the GMS Admin climate desk read them from `GET /api/v1/eregister/public/month-summary?month=YYYY-MM`,
documented under "Public month summary" in the eRegister section, which also
returns mean wind, prevailing direction and maximum gust (not shown on the climate pages yet).

## Weather authoring

These endpoints require a bearer token and evaluate the existing live GMS product
access policy on every request. Account activation alone grants no authoring access.

| Endpoint                                       | Contract                                                                                                                                                                                                                                                                                    |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/wxproducts/products`              | `{ products: StoredProduct[] }`; all authorized authored product kinds/dates, including drafts and historical products; newest update first with ID tie-break. Optional `kind` and `issue_date` filters (date includes undated drafts; with `include_published_issue_date=true` also products whose published revision has that date), `limit` (1–100, default 100), `offset` (default 0). |
| `POST /api/v1/wxproducts/products`             | Body: `id`, `expectedRevision`, `kind`, `values`, `action` (`draft`, `publish`, `withdraw`), `changeSummary`, `reviewed`; returns `StoredProduct`, which also gives `publishedIssuedAt`, the issue time of the published revision (null without one)                                                                                                                                           |
| `GET /api/v1/wxproducts/products/{id}/history` | `{ history: [...] }`; up to 100 newest permitted revisions, exposing action, revision, actor name, note and timestamp, never revision content or actor IDs                                                                                                                                  |

### Tracked tropical systems (added 24 Oct 2026)

A tracked system is the GMS identity of one tropical system across outlook issues,
labelled by season and sequence (`GMS 2026-07`, assigned at creation). It lives in
the wxproducts database (`tropical_systems`, migration `wxproducts_0003`). Each
outlook system in a revision may name it in `guidance.systems[].tracked_system_id`;
saving an outlook draft or publication then writes one row per linked system into
`tropical_system_entries` in the same transaction (name, type, position, movement in
knots, 48-hour and 7-day formation chances, source NHC edition IDs). The entries are
a derived index: `tropical_systems.rebuild_entries` recreates them from revisions.
A save is refused (422) when a linked system is unknown, closed, or linked twice, or when a movement speed has an unknown unit (kt/kn/knots, mph, km/h, m/s spellings are normalised) or exceeds 500 kt. NHC identifiers must carry the season year: storms `al072026` (numbers 01-89), invests `al942026` (90-99). On `PATCH` the format is checked only when the value changes (422), so a system saved with an older short id (`al07`) can send it back unchanged. Each entry also stores the NHC storm id the system had when the revision was saved (`wxproducts_0005`, which stamps each existing entry once with its system's current id, so check no unpublished id edits are pending at deploy). Concurrent saves lock the linked systems `FOR NO KEY UPDATE` in id order, and system edits (including merges) queue on one advisory lock, so opposite merges cannot form a loop.
Every change to a system's identity (name, type, NHC ids, close, merge, reopen) is also written, with before/after values, actor and optional `reason`, to the append-only `tropical_system_changes` table (migration `wxproducts_0004`); it is not exposed by any route. A merge is refused (422) when it would create a continuation loop or target a system closed as a duplicate.
`GuidanceFact` also gained `edited` (default false) and `source_value`, so an edited
pre-filled value keeps the NHC original. All new fields are optional and additive.

Staff routes need product access to the `outlook` kind (403 otherwise):

| Endpoint                                                      | Contract                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/v1/wxproducts/tropical-systems`                     | `TropicalSystemList`; optional `status` (`active`, `closed`), `season` (2000–2100), `limit` (1–200, default 100), `offset` (0–10000); newest season and sequence first                                                                                       |
| `POST /api/v1/wxproducts/tropical-systems`                    | Body `TropicalSystemCreate` (`name`, `feature_type`, optional `season`, `nhc_storm_id`, `nhc_invest_id`); 201 `TropicalSystemRead` (creation is the first row of the change trail); 409 when the NHC storm identifier is already linked                      |
| `PATCH /api/v1/wxproducts/tropical-systems/{system_id}`       | Body `TropicalSystemUpdate`; rename, link identifiers, close with `closed_reason` (`dissipated`, `merged`, `out_of_area`, `duplicate`; `merged` needs `continued_as_id`) or reopen with `status: active`; closing or merging needs `reason` (422 without it) |
| `GET /api/v1/wxproducts/tropical-systems/{system_id}/history` | `TropicalSystemHistory`; every entry oldest first, drafts included                                                                                                                                                                                           |

Public routes are anonymous and `no-store` (like every wxproducts public route), and only ever show published issues:
an entry is public when its product's current published snapshot has the entry's
revision, so a withdrawn outlook disappears from both.

| Endpoint                                                     | Contract                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/wxproducts/public/tropical-systems`             | `TropicalSystemPublicList`; the systems listed in the most recent current published outlook, each with its `latest` entry from that issue. `name`, `feature_type` and `nhc_storm_id` come from the published entry, so staff renames and NHC id edits show only after the next publish; `status` is the live state, so a closed system stays listed (as closed) until the current outlook stops listing it. The current outlook is chosen in SQL (`latest_current_outlook`) |
| `GET /api/v1/wxproducts/public/tropical-systems/{system_id}` | `TropicalSystemPublicHistory`; published entries oldest first; `name`, `feature_type` and `nhc_storm_id` from the latest published entry, `status` live; 404 when the system was never published                                                                                                                                                                                                                                                                            |

`StoredProduct` preserves the editor shape: `id`, `kind`, `values`, `revision`,
`publishedRevision` (nullable), and `updatedAt`. Errors use `detail`: a string for
application errors, or an array for request-schema errors. Statuses include 401
(authentication), 403 (access), 409 (stale revision/invalid withdrawal), 422
(validation), and 503 (storage unavailable). Successful private responses are
`no-store`. Inaccessible/missing history returns an empty list without exposing
another product's content.

Drafts can be incomplete. Publication requires valid visible fields, preview
confirmation, non-expired validity, and a note after the first save. Withdrawal
requires a reason and retains the saved draft. FastAPI derives scheduled forecast
boundaries and actor identity; client-supplied actor fields are rejected. Saving a
new draft preserves the previous published snapshot. Product changes and immutable
revision history commit in one weather-database transaction. Concurrent first
saves and updates produce a conflict instead of silently overwriting records.

Kubb generates the request and response types from these Pydantic/OpenAPI schemas.
The editor's field definitions are checked against FastAPI's `fields.json`; browser
validation provides feedback, while FastAPI enforces the publication rules.

During the typed-products rollout, the `outlook` kind uses a discriminated union
with a typed `OutlookValuesDraft` payload for authoring and preview requests. Its
published values require the fields marked `requiredOnPublish` in `fields.json`.
The remaining kinds temporarily use the legacy string-value branch and will be
migrated independently. The anonymous public feed intentionally retains its
legacy-compatible `values: { [key: string]: string }` response until external
consumers of that feed have been inventoried.

## Documentation Endpoints

FastAPI docs are enabled only when `ENVIRONMENT` is `local` or `staging`:

| Endpoint               | Purpose              |
| ---------------------- | -------------------- |
| `/swagger`             | Swagger UI           |
| `/redoc`               | ReDoc                |
| `/scalar`              | Scalar API reference |
| `/api/v1/openapi.json` | OpenAPI JSON         |

In production, the app disables `openapi_url`, Swagger, and ReDoc. Do not rely on production API docs being available.

## Generated Client Contract

`@barrelsgd/api-client` is generated by Kubb from `apps/api/fastapi/openapi.json`.

Source files:

- `packages/api-client/kubb.config.ts`
- `packages/api-client/src/gen/`
- `scripts/api/check-api-drift.mjs`
- `.github/workflows/ci-api-client.yml`

Rules:

1. Never manually edit `packages/api-client/src/gen/`.
2. After changing FastAPI route contracts, update `apps/api/fastapi/openapi.json`.
3. Run `pnpm generate:api-client`.
4. Run `pnpm check:drift`.
5. Run `node scripts/api/check-api-breaking.mjs --base origin/dev`. CI runs the same check on PRs into `dev` (`api-breaking-changes` workflow) and fails on a removed route or method, new required input, or removed or retyped output. Prefer an additive change; if a break is intended, update every consumer and label the PR `breaking-change`.
6. Commit `openapi.json` and generated client changes together.

CI also regenerates the client and fails if `packages/api-client/src/gen` differs from the committed output.

### oasdiff breaking-change check

The same `api-breaking-changes` job then runs [oasdiff](https://github.com/oasdiff/oasdiff)'s full breaking-change rule set (`oasdiff/oasdiff-action/breaking`, pinned by SHA) on the PR's `openapi.json` against the base branch, and fails on any error-level change. It covers more than the hand-written check, for example:

- enum changes beyond a plain list diff: a request field, parameter or header newly restricted to an enum, and enums reached through `x-extensible-enum`;
- required/optional flips in responses: a response property that was always present becoming optional;
- security: an endpoint's security requirement removed (for example `HTTPBearer` dropped from a route);
- new bounds: `maxLength`, `maximum`, `minItems` and similar limits set or tightened on request input;
- a removed response media type or success status code;
- a type of the contract that gets another name. A list of fixed values without a name of its own is named after the first schema in the alphabet that holds it, so a new schema that shares a field with an existing one takes a name that sorts after it (`PublicWarningLater`, not `PublicLaterWarning`).

Settings live in `scripts/api/oasdiff.yaml`. It lowers one rule to a warning: a new enum value in a response (`response-property-enum-value-added`), because adding a status is how the API grows and the generated client ships in the same PR, which matches `check-api-breaking.mjs`. Explain any new override in that file.

Run it locally with `pnpm check:api-breaking:oasdiff` (or `scripts/api/check-api-breaking-oasdiff.sh <base-ref>`). It needs the `oasdiff` binary from its [releases](https://github.com/oasdiff/oasdiff/releases) on `PATH` or in `OASDIFF`; it is not installed by `pnpm install`.

**Override:** the `breaking-change` label covers both checks. With the label, the oasdiff step still runs and prints its findings but cannot fail the job. Only add the label when the break is intended and every consumer is updated in the same PR.

## Authentication

The API supports two auth paths:

| Flow                  | Endpoint                                                                    | Use                                         |
| --------------------- | --------------------------------------------------------------------------- | ------------------------------------------- |
| OAuth2 password grant | `POST /api/v1/auth/token`                                                   | Direct API consumers and tests              |
| Web session           | `POST /api/v1/auth/sessions` then `POST /api/v1/auth/sessions/access-token` | Browser apps using an opaque session cookie |

`POST /api/v1/auth/sessions/access-token` also answers `recorded_under_13`
(boolean or null, added 2 January 2027). It is set only for an
Events session: true when the account has a date of birth on record that says
under 13, otherwise false. Events identifies a member only when the answer is
`false` (ADR-0085). The date is never sent.

Every auth route lives under `/api/v1/auth`. On 16 October 2026 the remaining
outliers moved, with no aliases (operation IDs unchanged unless noted):

| Before                                                                      | After                                                                                          |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `/login/access-token`                                                       | `/auth/token`                                                                                  |
| `/login/session`, `/login/session/{access-token,refresh,logout,logout-all}` | `/auth/sessions`, `/auth/sessions/{access-token,refresh,logout,logout-all}`                    |
| `POST /login/test-token` (`authTestToken`)                                  | `GET /auth/staff/me` (`authGetStaffMe`): the staff gate check                                  |
| `POST /password-recovery/{email}`                                           | `POST /auth/password/recovery` with `{ "email" }` in the body                                  |
| `POST /password-recovery-html-content/{email}`                              | `POST /auth/password/recovery/preview` with `{ "email" }`; subject in `X-Email-Subject`        |
| `POST /reset-password/`                                                     | `POST /auth/password/reset`                                                                    |
| `/auth/modern/email/{request,confirm}`                                      | `/auth/password/setup`, `/auth/password/setup/confirm`                                         |
| `/auth/modern/{email-code,google}/*`                                        | `/auth/{email-code,google}/*`                                                                  |
| `/auth/modern/security*`                                                    | `/auth/users/me/security*`                                                                     |
| `GET /2fa/status`, `POST /2fa/{setup,activate,disable}`                     | `GET /auth/users/me/security/2fa`, `POST /auth/users/me/security/2fa/{setup,activate,disable}` |

**Reset and sign in (#3085).** `POST /auth/password/reset/sign-in` (public: the single-use reset link is the proof, 5 a minute) takes `{ token, new_password, totp_code?, client_type?, app_name? }`, saves the password like `POST /auth/password/reset` (every session of the account ends) and answers `{ message, session }` with a new session in the shape of `POST /auth/sessions` (`session` is null for an account still waiting to set a password, which password sign-in refuses). An account with two-step verification must send `totp_code`: without a right one the answer is 400 "Two-factor authentication code required or invalid" and nothing changes, the link stays usable. **Deprecated 27 Dec 2026** (ADR-0086, amended the same day): the reset page uses `POST /auth/password/reset`, which ends every session, opens none and answers `{ message, email, password_ready }` (`password_ready` is false for an account still waiting to set a password, which signs in with an emailed code) and clears the sign-in lock of wrong passwords, not the authenticator's; the person then signs in with the new password and any second step, as OWASP advises. Remove the route in the release after the one that ships this.

**Breached passwords (#2422).** These routes answer 400 "This password has appeared in a known data breach. Choose a different password." when the new password is listed in a breach: `POST /auth/users` (admin-created account), `PATCH /auth/users/{user_id}` when the body sends `password`, `PATCH /auth/users/me/password`, `POST /auth/password/reset`, `POST /auth/password/reset/sign-in`, `POST /auth/password/setup/confirm` (sign-in setup and activation links), and the email-verification link that sets a password. Each check runs after the token lookup or the current-password check and before the link is spent or any field changes. Not checked: public sign-up (it takes no password), sign-in (`POST /auth/token` and the other login routes), seeding, and random placeholder passwords. The check sends only the first five hex characters of the password's SHA-1 to the Pwned Passwords range API, fails open after 2 seconds, and is on in production only unless `BREACH_CHECK_ENABLED` says otherwise (`docs/env.md`).

### App-scoped sign-in (ADR-0016)

**Joining apps (16 October 2026; amended by #3081, see "Joining a
self-service app" below).** Self-service apps (Events, weather, mbia, signal,
docs, elections) no longer ask "Join <app>?": the handoff issues the code and
the role is granted when the app redeems it. `join: true` still grants at
once. GMS Admin (`scope="staff"`): the 409 detail starts "Request access";
`join: true` records `staff_access_requested_at` and returns 403
`"Your request is waiting for an administrator to approve it."` until an
administrator approves. CMS cannot be joined (superuser grant). On
`POST /auth/account/apps`, `AccountAppPublic` adds `can_join`, `pending` and `url` (where the app lives in this environment);
`POST /auth/account/apps/{app}/join` returns `{joined, pending}`. Email
verification never gates any of these. `OnboardingStatus` no longer reports an
`email_verification` blocker. `AccountAppPublic` also carries `connected_at` and
`source` (`sign_in`, `store`, `invite`, `account`, `backfill`) from the open
connection record (ADR-0072, #2539); both are null when no connection is open. They
are additive and do not change access.

Self-service apps (Barrels Events first) sign people in on their own pages and keep
their own host-only cookie. All routes are public and rate-limited:

| Endpoint                                                              | Use                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/auth/apps/{app}`                                         | Sign-in methods offered and whether sign-up is open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `POST /api/v1/auth/apps/{app}/email-code/start` · `/verify`           | Passwordless email code; account created on first verified code                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `POST /api/v1/auth/apps/{app}/login`                                  | Email and password                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `POST /api/v1/auth/apps/{app}/google/start` · `/complete` · `/finish` | Google with the app's redirect URI                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `POST /api/v1/auth/apps/{app}/phone-code/start` · `/verify`           | SMS/WhatsApp code for linked numbers (disabled until a provider is configured)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `POST /api/v1/auth/account/apps`                                      | List single sign-on apps with `joined` and `can_leave`; body is the auth.barrels.gd account `session_token` (an app session gets 401)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `POST /api/v1/auth/account/apps/{app}/join` · `/leave`                | Join (default role) or leave (remove it and end that app's sessions only) a self sign-up app; `leave` returns `still_has_access` when another role keeps access; staff apps return 403                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `POST /api/v1/auth/account/apps/{app}/consent`                        | What the app reads about the signed-in person (ADR-0072 decision 2, #2541): `fields` (name and email, then the fields the app declares in the server registry), `version` to send back with the handoff (null when nothing is asked), `consent_required`, `consented_at` and `granted_fields`. Body is the account `session_token` (the auth.barrels.gd session or the account app's own; any other app session gets 401); a person only ever sees their own answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `POST /api/v1/auth/apps/{app}/phone/link/start` · `/verify`           | Signed-in member links a phone number                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GET /api/v1/auth/apps/{app}/me/apps`                                 | Zone `me`, the shared Apps sheet (ADR-0072 decision 5, #2542): with this app's own bearer token, `{app_keys}` for the signed-in person only, in registry order: self-service apps with an open connection that the person can still use, plus staff or admin-granted apps they can use now (never `account`, never a superuser-only tool for anyone else). Keys only: no labels, sessions or personal data. Another app's token, an account session token, a revoked session or no token is 401; an unknown app 404; 60 a minute (429)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `POST /api/v1/auth/apps/{app}/handoff`                                | Single sign-on (ADR-0017): auth's server swaps the account session plus a `state` for a one-use, 60-second code and the app's `callback_url`. A public client (phone app, ADR-0086) also sends `code_challenge` (S256, 43 characters), `code_challenge_method: "S256"` and a registered `redirect_uri`: 400 when any is missing, `plain`, or the URI is not an exact registry match (the schema refuses `plain` with 422); `callback_url` is then that URI. A self-service app gets its code with no join step (the default role is granted at redeem, #3081); a staff app answers 409 "Request access" until `join: true`; 403 = no access. An app that declares profile fields (`photo`, `phone`) answers 409 `code=app_consent_required` until the person answered its consent screen (before first use, again when the declared list changes, and after Leave); the retry sends `consent_fields` (the ticked fields) with `consent_version` (the `version` the screen showed), both or neither (422), a stale version is 409 again and an undeclared field 400; the answer is recorded at redeem |
| `POST /api/v1/auth/apps/{app}/handoff/redeem`                         | The app's server swaps `code`, `state` and its `client_secret` for a new session in that app only (401 for a wrong or missing secret). A public client (ADR-0086) sends `code_verifier` and the same `redirect_uri` instead of a secret and gets the same `SessionLoginResponse` as email-code verify; a missing verifier or redirect URI is 400 and leaves the code usable, while a wrong verifier, state, redirect URI or app is 400 and spends it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `POST /api/v1/auth/apps/{app}/deleted-accounts/check` | For the server of a staff app that keeps its own copy of the people who opened it (the CMS): it sends its `client_secret` and up to 500 `account_ids`, and gets back `deleted`, the ids of those who deleted their account. 401 for a wrong secret and for an app that has none. An unknown id is left out, so an app that talks to the wrong server clears nothing (#1986) |

Responses are `SessionLoginResponse`. Access tokens from these sessions carry an
`app` claim: staff routes return 401 for them, and app routes accept only their own
app's tokens. `/auth/sessions/access-token` and `/auth/sessions/refresh` keep the
claim for app sessions. The cookie-authenticated routes (`/auth/browser/session` and
the `BrowserUser` routes) refuse app-scoped sessions, matching the token rule.
An access token minted from a session carries its id (`sid`) and dies with that
session: after logout, logout-all, a refresh (which replaces the session), a password
change or reset, or any other revocation, it gets 401 "Your session has ended. Sign in
again." on every bearer route, without waiting for `exp`. Since v1.16.0 (#2187)
`POST /auth/token` also creates a `password-grant` session, so its tokens carry a
`sid` and end with that session too. Every access token carries `typ: "access"`,
and every bearer verifier refuses another type. Tokens minted before v1.16.0 (no
`typ`, no `sid`) keep working until they expire, at most 60 minutes, while
`ACCEPT_UNTYPED_ACCESS_TOKENS` is on (switch-off: #2189).
A later release (#2919) adds a key id, issuer and per-app audience to access tokens.
Clients must treat the token as opaque.
Session lifetimes (#2915): privileged sessions (superusers, holders of a privileged
permission, staff-scope apps, CMS) last 12 hours from sign-in
with a 1-hour idle timeout; other sessions last 30 days with a 14-day idle timeout. These
are the configurable defaults (`SESSION_*` settings), and an app's `max_session_hours` can
shorten the absolute limit, but no registered app sets one (#3757, ADR-0086): every app gets the
everyday rule (30 days, 14 idle) unless the person is privileged, so clients must not assume
30 days for every person. Refresh never extends the
absolute limit. Past either limit, `/auth/sessions/access-token`, `/auth/sessions/refresh`,
the cookie routes and bearer tokens answer 401 with `code` `session_expired` or
`session_idle`, and the session is revoked. An idle session of a staff app answers `session_locked`
instead and is kept: `POST /auth/sessions/unlock` opens it again with a passkey or the password. `POST /auth/sessions/state` allows 300 requests a minute for each session, `unlock` and `unlock/options` 30 (429 after that). `DELETE /auth/users/me/security/sessions/{session_id}` on a staff app ends the whole sign-in of that browser, on an account session also its staff apps, on any other app that app only. The code of a revoked session is on the first refusal only: a repeat
exchange of the revoked session is a plain 401 without it, and an expired bearer JWT fails
validation (plain 401) before the session check, so clients must not rely on the code being
present on every refusal. On the access-token exchange and the cookie routes, a request with `X-Background-Request: 1` is
checked but does not move the idle clock; refresh always rotates the session and counts as activity. Details: `docs/api/app-session-safeguards.md`.
Single sign-on is available only for apps with a configured client secret
(`EVENTS_SSO_CLIENT_SECRET`, `GAA_ADMIN_SSO_CLIENT_SECRET`, `CMS_SSO_CLIENT_SECRET`).
Only the account session from auth.barrels.gd (a session belonging to no registered
app) can start a handoff. Staff apps (`gaa-admin`, `cms`) have no sign-in routes of
their own: their handoff requires an approved staff account and their sessions mint
ordinary staff tokens without an `app` claim. `POST /auth/sessions` ignores an
`app_name` that names any registered app. The cookie-authenticated routes read
GMS Admin's host-only cookie, `admin_session` (`BROWSER_SESSION_COOKIE_NAME`).

Barrels HR registers as the `hr` staff client. Its handoff and redeem endpoints
return 503 while `HR_SSO_CLIENT_SECRET` is empty. An approved staff account gets an
ordinary staff bearer token, with the same permission checks as other staff sessions.

**Public accounts (ADR-0017 step 4).** Any active account can sign in at
auth.barrels.gd (`POST /auth/sessions`, Google) and hold an _account session_:
a session that belongs to no registered app. Its token has no `app` claim, but
staff approval (`registration_pending=false`) is still required by every staff
route. Only these self-service routes accept unapproved accounts (`AccountUser`):
`GET /auth/users/me`, `PATCH /auth/users/me/password`, `/auth/users/me/security/2fa*`,
`GET /auth/users/me/security`, `POST /auth/users/me/security/recovery-codes`,
`DELETE /auth/users/me/security/sessions/{id}`, `GET /auth/access/me` and
`POST /auth/users/me/staff-access-request`. The last one sets
`UserPublic.staff_access_requested_at` (idempotent); staff setup
(`GET /setup/staff`) lists approved staff plus accounts that asked.
HR setup under `/hr/setup/*` (staff, grades, policies, balances, catalogue,
registration approval) is open to holders of `hr.setup.manage` for the organisation
they administer only (offboarding needs `hr.staff.offboard`, registration approval `hr.staff.approve_registration` and the catalogue import `hr.catalogue.apply`, split from it in #3424; `hr-admin` holds all of them). `GET /api/v1/hr/org/staff?organisation_id=` and `GET /api/v1/hr/org/staff/{user_id}?organisation_id=` (`hr.staff.read`, #3790) read the staff list and one staff record for hr.barrels.gd under the same per-organisation rule (the list takes `limit`, default 1000, max 2000, and `offset`, ordered by user id; hr.barrels.gd reads every page); a person outside the organisation is a 404. `GET /api/v1/auth/org/roles?organisation_id=` (`auth.roles.read`) lists the ordinary roles the caller may assign there, capped by their own delegation ceiling: the request names that organisation (`organisation_id`, or the
department or employee it acts on), and anything else gets 404, while a missing
organisation gets 403 (the OpenAPI 403 and 404 descriptions on these operations say the same).
Superusers keep every organisation. The roles that a job suggests (`/hr/setup/job-roles*` and
`POST /hr/setup/staff/{user_id}/job-roles`, ADR-0055) are superuser-only, answer 404 until the `job-roles`
release switch is on, and every write needs a recent step-up. Saving a grade or a list changes nobody's
access; the confirmation is all or nothing, answers 409 when the job or a role changed since the page was
read, and refuses the caller's own roles. Role bundles
(`/hr/setup/roles`) stay superuser-only because they are shared across organisations
(issue #1080), and changing one needs a recent step-up (#4203); product-access policies need `wxproducts.access.manage` (#3424).
`POST /auth/token` (machine clients) still requires staff approval.
`POST /auth/email-code/start` and `/verify` sign in to the account with a
6-digit emailed code (the first verified code creates the account when sign-up is
open); they open the same account session as password and Google sign-in. This is
the sign-up path too (#958): `/signup` in the auth app asks for an email only.
Start replies the same for known and unknown addresses and never waits on mail.
Limits: one code per mailbox per 60 seconds, five per mailbox per hour, twenty
per client address per hour (mailboxes fold `+tags`, and Gmail dots, before keying).
A code sign-in confirms the email, writes an audit entry (`code_sign_in`), and on
an unverified account clears any earlier password and revokes its sessions
(`pw_retired`). `POST /auth/users/signup` is retired: it never creates an account; it
answers like `email-code/start` (the same generic reply for every address) and
sends a sign-in code. Its success response changed from 201 UserPublic to 200
Message (breaking change, #958).

Approval policies (#3905): `PUT /api/v1/hr/setup/policies/{key}` and `PUT /api/v1/hr/setup/workflows/{template_id}` refuse turning `allow_self_approval` on or `require_distinct_approvers` off unless the caller holds `hr.approval_policy.weaken` (organisation-wide, in no default role, implicit for superusers) and has a fresh step-up (403 `step_up_required`). The safe direction needs only `hr.setup.manage`. Each change to either flag is audited (`approval.policy`) with the old and new values.

Public sites registered for single sign-on (`weather`, `mbia`, `signal`, `docs`)
have no sign-in routes of their own. Since #3081 they join like every
self-service app: the handoff marks the code and grants their `<key>-member` role
(`app.<key>.access`) at redeem, instead of returning 409 (see "Joining a
self-service app"). The exception is `account` (`join_prompt=False`), whose role is
granted at handoff start.

Superuser invitations (ADR-0059 rule 1). `POST /auth/superuser-invitations` (create),
`GET /auth/superuser-invitations` (open invitations, no tokens) and
`POST /auth/superuser-invitations/{id}/revoke` need a superuser with an enrolled
authenticator whose session passed two-step sign-in (403 otherwise). Create takes
`email` and `reason` (10 to 500 characters) and answers 201 without the token; the
emailed link is valid 24 hours. Two public routes follow the link:
`POST /auth/superuser-invitations/code` (`token`; emails a six-digit code to the
invited address, with the email-code limits, and answers the same Message either
way) and `POST /auth/superuser-invitations/accept` (`token`, `code`, optional `totp_code`; grants
superuser, clears staff approval, verifies the email, writes one `superuser_granted`
audit row and returns an account session). An existing verified account with an
authenticator must also send `totp_code`. An unverified account is cleared first. The
emailed link carries the token in its fragment (`#token=`), never in the query string.
Single use; a wrong code, replay, expiry, revocation or a closed inviter is refused with
400. Limits: five invitations per inviter per hour and
twenty per day. Routes are additive; no existing route changes.

Browser apps should store only the opaque session token in an `httpOnly` cookie. Server Components or route handlers exchange that session token for a short-lived bearer token before calling FastAPI.

Session login, refresh, and session-token exchange responses return the deliberately
reduced `SessionUserPublic` projection (`id`, `email`, `full_name`, `is_active`, and
`is_superuser`), not the full `UserPublic` profile. `token_type` is the literal
`"bearer"`; both shapes are generated into the shared client.

### Authentication audit events (#2916)

Each event is one `audit_entry` under the account (`entity_type` `account`, `record_type`
`account_security`, readable through the audit routes), written by
`src/auth/audit_events.py`. `changes` carries `security` (the action), `method`
(`password`, `email_code`, `authenticator`, `logout`, `account`), `outcome` (`ok` or
`failed`), `app` when an app's sign-in, and `request_id`. Actions (at most 20 characters):
`password_sign_in`, `sign_in_failed`, `sign_in_locked`, `factor_failed`, `factor_locked`,
`password_changed`, `password_reset`, `session_revoked`, `sessions_revoked_all`, plus the
earlier `code_sign_in`, `totp_enabled`, `totp_disabled`, `recovery_code_used`,
`recovery_replaced`, `step_up`, `step_up_failed`, `identity_confirmed` and
`identity_conf_failed` (a wrong "Confirm it's you" proof).

- No password, code, token, hash, address or IP is written. A failed sign-in of an address
  with no account writes nothing.
- The write runs in a savepoint: a failure is logged (action and user id only) and the
  sign-in carries on. Failure paths that end in an error commit their own row.
- No retention job purges `audit_entry` today. The table is append-only in the database
  (#2920): a trigger refuses DELETE, and UPDATE except a redaction of values through
  `audit.service.redact_changes` (`src/audit/AGENTS.md`).

## Error Shape

The current API uses FastAPI-style JSON errors, not RFC 7807 Problem Details.

Implemented examples:

| Situation                                                                                                                                                 | Shape                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `AppException`                                                                                                                                            | `{"detail":"message"}`                                                                                                                                                                                                                                                                                 |
| Request validation (`RequestValidationError`)                                                                                                             | `{"errors":[{"type","loc","msg"}]}` (422)                                                                                                                                                                                                                                                              |
| Unique violation not mapped by the code (SQLSTATE 23505)                                                                                                  | `{"detail":"Resource already exists or constraint violation"}` (409)                                                                                                                                                                                                                                   |
| Any other database integrity error, or a Pydantic error raised in server code                                                                             | Server error: `{"detail":"Internal Server Error"}` (500), logged and reported to Sentry                                                                                                                                                                                                                |
| FastAPI `HTTPException`                                                                                                                                   | `{"detail": ...}`                                                                                                                                                                                                                                                                                      |
| Rate limit exceeded (SlowAPI)                                                                                                                             | `{"error": "Rate limit exceeded: ..."}` (429); routes without their own limit share a default of `DEFAULT_RATE_LIMIT_PER_MINUTE` (1000) a minute per client address (answered only when `DEFAULT_RATE_LIMIT_MODE` is `enforce`; `log` by default), never applied to probes, webhooks or internal hooks |
| Account lockout after failed sign-ins (5 from one client address, or 10 from anywhere, within 15 minutes; unknown emails alike; expires after 15 minutes) | `{"detail": ...}` (429)                                                                                                                                                                                                                                                                                |
| Public weather product feed (`/wxproducts/public/*`)                                                                                                      | `{"error": "..."}` (400, 404, 503)                                                                                                                                                                                                                                                                     |

Shared statuses are declared once, not per route (`declare_shared_errors` in `src/openapi_responses.py`, applied when the document is built; #3090): every operation that takes `X-Barrels-Organisation` lists 400 (header missing or blank); every operation with a bearer security requirement lists 401, and 403 for account sign-ins (`OAuth2PasswordBearer`; Events app sessions are not accounts, and a route with its own 403 keeps it). A route's own entry for the same status wins. Events routes take an Events app session and refuse an account token with 401 (ADR-0016).

An `AppException` body may also carry an optional `code` next to `detail`: a stable
machine-readable reason that clients match on instead of the wording of `detail`
(the roster rule warnings use `ROSTER_RULE_WARNINGS` the same way). It is additive;
`detail` is unchanged, and the code is not part of the OpenAPI schema. Codes today:

| Code                        | Status | Route                                                                                                              |
| --------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------ |
| `ATTEMPT_EXPIRED`           | 409    | `POST /events/listings/{slug}/orders` (a replayed `Idempotency-Key` found an expired order)                        |
| `CAP_ALERT_CHANGED`         | 409    | `POST /cap/alerts/{id}/submit`, `/approve`, `/publish`, `/emergency-publish` (the saved warning was edited)        |
| `CARD_PAYMENT_UNAVAILABLE`  | 503    | `POST /events/listings/{slug}/orders` (card checkout could not start)                                              |
| `EVENTS_NOT_ENABLED`        | 403    | the Events organiser gate, for example `GET /events/manage` (the organiser's organisation has Events switched off) |
| `ORGANISATION_NOT_REJECTED` | 409    | `POST /events/manage/organiser/resubmit`                                                                           |
| `UPLOAD_DAILY_LIMIT`        | 429    | `POST /storage/uploads` (the account's daily upload bytes are used up, #2346)                                      |
| `UPLOADS_NOT_CONFIGURED`    | 503    | `POST /storage/uploads` and `POST /storage/uploads/{upload_id}/complete`                                           |

A request-validation 422 is documented as `ValidationErrorResponse`: each error
carries only `type`, `loc` and `msg`. FastAPI's `input` and `ctx` fields are never
returned (`src/exceptions.py`), so submitted values do not echo back.

Documented error bodies: every documented 4xx except 422 names a body schema in
the OpenAPI document. `ApiError` (`detail: string`) covers 400, 401, 403, 404 and
409. A 429 documents `ApiError | ErrorMessage` (`error: string`) because the
rate limiter and the account lockout answer with different keys. eRegister
observation routes name their 422 bodies too (see eRegister below). Shared
constants live in `src/openapi_responses.py`; `tests/test_error_response_bodies.py`
pins the runtime bodies. The `AuthoringError` model on wxproducts authoring
routes allows `detail` to be a list, which the runtime never sends; it is kept
for compatibility.

HTML routes (for example the unsubscribe pages and the password recovery
preview) declare their error bodies under the page's media type, or name
`application/json` explicitly when the error is JSON. `ApiError` under `text/html`
is a contract error that `tests/test_openapi_contract.py` rejects.

Request bodies are named: every `requestBody` is a `$ref` to a named component.
A body that may be omitted or sent as `null` is a `RootModel[X | None]` wrapper
(for example `QcDecisionBody`), and a bare array is a `RootModel[list[...]]`
(`NotificationPreferenceUpdateList`). The wire format did not change.

Contract rule for new endpoints: return structured JSON errors and document non-obvious status codes in the route `responses` metadata. Spread the shared constants (`AUTHENTICATED`, `NOT_FOUND`, `CONFLICT`, `BAD_REQUEST`) so each 4xx carries its body model, and give every request body a named schema.

## Request IDs

Every response carries an `X-Request-ID` header (exposed to browsers through CORS).
A caller may supply its own `X-Request-ID` of 8–64 characters from `A-Z a-z 0-9 . _ -`
and the API echoes it back; anything else is replaced with a random 32-character
ID, so the header cannot inject log content. The same ID is written to every log
line for that request (`request_id` in JSON logs) and set as the `request_id`
Sentry tag, so a failed call can be traced from the browser to the API log and
the Sentry event. It is random and carries no user data. The header is not part
of the OpenAPI schema.

## Organisations (ADR-0022)

Platform organisations live in the `org` schema. `GET /api/v1/organisations/mine`
returns the signed-in account's active memberships (`membership_id`, `role`
`owner | admin | member`, `status`, `joined_at`) each with an organisation summary
(`id`, `slug`, `name`, `kind` `barrels | client | business`, `status`,
`verified_at`). It needs any active Barrels account, not staff approval. Existing
HR employers keep their `hr.organisation` id (for example `gaa`); new
organisations get immutable `org_<hex>` ids.

Control plane (superuser only, used by `apps/web/admin`): `GET /api/v1/organisations`
lists every organisation ordered by name (`page`, `size`, `q` on name or slug,
`status`, `kind`) with `active_member_count`, and `GET /api/v1/organisations/{id}`
adds the app entitlements (`apps`). Both return 403 to non-superusers, including
organisation owners, and 404 for an unknown id. They read across organisations on
purpose and take no `X-Barrels-Organisation` header. The detail also lists
`available_apps` (every key in the app registry).

Control-plane writes (superuser only, all return the refreshed detail and are
audited under the `platform_organisation` history subject): `POST /organisations`
(`name`, `kind` barrels, client or business, optional `slug`; 409 when taken, 422 when it is a platform reserved name from `docs/ports.md`),
`PATCH /organisations/{id}` (`name`, `slug`, `kind`, `status` active or
suspended; at least one field), `POST /organisations/{id}/verify` and
`/unverify` (body `{reason}`, 3 to 500 characters; 409 when already in that
state), `PUT /organisations/{id}/apps/{app_key}` (body `{enabled}`; 422 for a key
outside the registry) and `GET /organisations/{id}/admin/members` (roster of any
organisation). A suspended organisation is refused with 403 by every
`X-Barrels-Organisation` route. A verified organisation shows its linked Events
organiser as `verified`.

**Privileged MFA enrolment (issue #501).** With `AUTH_PRIVILEGED_MFA_MODE=enforce`
(the default outside `ENVIRONMENT=local`), a superuser or privileged-permission
holder (superuser, `user.manage`, or a CAP approve/publish key) without an enrolled
authenticator gets 403 on every `CurrentUser` route, the cookie routes, GMS Admin and CMS
admission, and (superusers only) the Events moderator and organiser routes, with a `detail` that starts `Set up two-step verification` and ends
`(mfa_enrolment_required)`. Account security (`/auth/users/me/security*`), sign-in
and sessions stay reachable so the person can enrol. Clients match the stable
suffix `mfa_enrolment_required`.

**Superuser admin powers (owner decision 2026-10-21).** All need an active
superuser with an enrolled authenticator _and a session that passed MFA_ (a
token without `sid`, or a session with empty `mfa_verified_at`, gets 403) in
every environment, whatever `AUTH_PRIVILEGED_MFA_MODE` says (403
`superuser_mfa_required: ...` when not enrolled). Activating 2FA on a privileged
account revokes its other sessions. They are limited to 30/minute.
Every call needs a `reason` of 10 to 500 characters that is stored in the audit trail:
`POST /organisations/{id}/admin/members` (`organisationsAddMemberAdmin`: body
`{user_id | email, role, reason}`; 409 when already a member; owner/admin need a
verified or administrator-activated target), `PATCH
/organisations/{id}/admin/members/{membership_id}` (`{role, reason}`) and
`DELETE` the same path (body `{reason}`); the last-owner rule applies (409).
Adding yourself works and is audited (`platform_organisation_member`, actor,
target, role, reason). This is the only way in: ADR-0022 still gives superusers
no bypass on `X-Barrels-Organisation` routes.

### Organisation context

Routes that act for one organisation read it from the `X-Barrels-Organisation`
request header (an `org_<hex>` id, or a legacy HR key such as `gaa`) through the
`OrgContext` dependency (`src/organisations/dependencies.py`). Browsers may send
the header cross-origin (it is in the CORS allow list).

| Situation                                                                 | Status                                                                 |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Header missing or blank                                                   | 400                                                                    |
| Organisation unknown, or caller is not an active member                   | 404 `Organisation not found` (identical, so existence is not revealed) |
| Organisation suspended                                                    | 403                                                                    |
| Member whose role is too low for the route (`owner` > `admin` > `member`) | 403                                                                    |

There is no superuser bypass. The caller needs any active Barrels account (the
same as the account routes), not staff approval. A route family may opt in to the session of its own app
(`session_app=` on `require_org_app` / `org_or_key`; `/bookings/org/*` accepts the
bookings app session, issue #472): that JWT then needs an active account with
`app.<key>.access`, and the membership, role and entitlement rules above are
unchanged. Every other app's token stays 401. The resolved organisation id is
written to every log line for the request as `organisation_id`. A route is only
described as organisation-isolated if it uses `OrgContext` and has a
cross-organisation denial test.

`GET /api/v1/organisations/current` returns the header's organisation and the
caller's role.

### Members and invitations (F4)

All routes below need `OrgContext` with at least the `admin` role, and the path
`{organisation_id}` must equal the header's organisation (otherwise 404).

| Route                                                    | Behaviour                                                                                                                                      |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /organisations/{id}/members`                        | Active members (`page`, `size`)                                                                                                                |
| `GET /organisations/{id}/invitations`                    | Pending invitations                                                                                                                            |
| `POST /organisations/{id}/invitations`                   | `{email, role}`; emails a single-use link valid 7 days; re-inviting replaces the pending one; 409 if already a member                          |
| `DELETE /organisations/{id}/invitations/{invitation_id}` | Revoke (409 once accepted)                                                                                                                     |
| `PATCH /organisations/{id}/members/{membership_id}`      | `{role}`                                                                                                                                       |
| `DELETE /organisations/{id}/members/{membership_id}`     | Sets the membership to `removed`                                                                                                               |
| `POST /organisations/invitations/accept`                 | `{token}` in the body, any signed-in account; 400 unknown, expired, used or revoked; 403 when the invitation was sent to another email address; 429 after 5 requests in 10 seconds per account |

Asking to join, and answering: `/organisations/me/join-requests` is the person's own
list (account or account-app session; the answer is the same whether an organisation
was found or not), `/organisations/{id}/join-requests` is for its owners and admins,
and `/organisations/admin/join-requests` for Barrels. Accepting always makes a plain
`member`. Rules: `docs/api/organisations-reference.md`, Membership and audit.

Admins manage members and admins; only owners invite owners or grant, change or
remove the owner role. The last active owner cannot be demoted or removed (409).
Only a SHA-256 of the token is stored; the token appears only in the email link
(`/organisations/accept?token=` on the auth app). Changes are audited under the
`organisation` history subject (`GET /audit/organisation/{id}`, admins and owners).

### Events organisers (F5)

Events organiser payloads carry `organisation_id` (the platform organisation
backing the organiser, null for legacy organisers). `GET /events/manage` also
returns `organisers` (every organiser the member manages), and `GET /events/manage`,
`POST /events/manage/listings` and `PUT /events/manage/listings/{id}` accept an
optional `?organiser=<slug>` to act for one of them. Access is the
`events.organiser.manage` permission or an active admin/owner platform membership.
`POST /events/manage/organiser` (any Events member) creates an unverified organiser
backed by a new platform organisation with the caller as owner (409 for a taken
address or a second pending request); moderators verify it through
`PATCH /events/moderation/organisers/{id}`. Publishing, cancelling or rescheduling a
listing and approving an organiser also write `outbox` rows (same Events transaction)
that the worker turns into notifications; no endpoint is involved.
Admin moderation (zone `admin`, staff session): `GET /admin/moderation/organisers`
(`?status=pending|approved|rejected`, paginated; `page` is 1 to 1000000 like the shared pagination, otherwise 422) and `GET /admin/moderation/organisers/{organisation_id}`
(case with owners, listing counts and verification history) are open to superusers and
`events.moderate` holders; `POST .../reject` (reason required) needs an MFA superuser.
`POST .../approve` needs the global key `events.organisers.approve` (superusers hold it) and
a fresh step-up (a non-superuser holder also needs an MFA session); it is refused with 403
for a member of the organisation and 409 for a rejected organiser unless the caller is a
superuser. Both go through `organisations.service.admin_set_verified`
(409 on a repeat decision, audit entry with the actor, `organiser.approved` /
`organiser.rejected` outbox row). A rejected organiser's owners or admins send
`POST /events/manage/organiser/resubmit` to return to `pending` (409 otherwise).
The legacy `PATCH /events/moderation/organisers/{id}` and `POST /organisations/{id}/verify|unverify` also need an MFA superuser and use the same path (organiser flag mirror, activity row, notification); the PATCH is 409 for a rejected organiser (resubmit first). Superuser override: an MFA superuser may approve a rejected organisation directly through `POST /admin/moderation/organisers/{id}/approve` or `POST /organisations/{id}/verify`. Approving a suspended organisation is 409.
`org.organisation` carries `verification_status`, `verification_reason` and
`verification_decided_at`; `verified_at` stays the single "verified" signal.
`GET /events/manage/{listing_id}/activity` returns that listing's append-only history
(`ActivityEntry`: action, actor id and current display name, changed-field summary),
newest first, for its organiser only.

Status values are typed, not free text (`src/events/transitions.py` holds the lifecycles). `StaffEventRow.status` in the Barrels staff picker is the listing literal `draft | published | cancelled` (`ListingStatusName`, the same values as `ManagedListing.status`); it was an untyped string. The org-zone order and ticket statuses (`OrgOrderStatus`, `OrgTicketStatus`) and the member's order status are literals too. No value was added or removed, so this is a schema tightening, not a break.

### Events catalogue taxonomy (ADR-0046, L3)

`GET /events/public/categories` returns the active two-level category tree
(`slug`, `name`, `applies_to`, `children`) with `listing_count` of upcoming
published, public-visibility, public-access listings. `GET /events/listings`
gains `type`, `category_slug`, `subcategory_slug`, `pricing`
(`free|paid|donation`), `access` (`public` only: private listings are never
listed) and `booking_mode`; the legacy `category` (ten frozen values), `price`
and `admission` are unchanged. Listing responses add `listing_type`,
`access_type`, `pricing_type`, `booking_mode`, `category_slug`,
`subcategory_slug` and `external_ticket_url` (defaults keep old clients valid).
`POST/PUT /events/manage/listings` accept the same fields, all optional, with
409 rules: the category must apply to the `listing_type`, the subcategory must
belong to the category, priced tiers need `pricing_type=paid`, `service` is
refused, and `access_type=private` forces `visibility=unlisted`.
`booking_mode=slots` (reserved for the Bookings bridge) and `booking_mode=external`
or `external_ticket_url` (set by Barrels staff through the later curation routes,
ADR-0048) answer 422 on the organiser routes. The organiser upsert schema does not
declare `external_ticket_url`; sending it still answers 422. External links are https only,
normalised, and refuse userinfo, control or bidi characters and non-ASCII hosts.

### Events tickets (E1)

`POST /events/listings/{slug}/orders` (Events member, 20/minute) claims free or
registration tickets: `{items: [{tier_id, quantity}]}`, 201 with the order and its
tickets. 409 when a tier is sold out, the claim exceeds the tier's `per_account_limit`
(set by the organiser on the tier, default 4, counted over the account's valid
tickets and unpaid holds), a paid tier cannot be collected online (the organiser has
no platform organisation or no `payments` entitlement) or the event ended.
Bot protection (#2349): the body takes an optional `turnstile_token`. While the API
has `EVENTS_TURNSTILE_ENABLED` (its own switch, default off; the global
`TURNSTILE_ENABLED` of the contact and newsletter forms never turns it on), a
missing or rejected token is 400 "Verification failed" before any stock is held,
verified with the platform `TURNSTILE_SECRET_KEY`; the switch on without that
secret is 503. The token must have been solved on one of
`EVENTS_TURNSTILE_HOSTNAMES` (Cloudflare's `hostname`); another host or none is
also 400. Outside production, a claim verified with one of Cloudflare's published
test secrets skips the hostname rule, because Cloudflare answers those with
`hostname: example.com` (#2721); production always applies it. A replay
of an order the member already started for this event with the same
`Idempotency-Key` is not checked again (tokens are single-use; the replay creates
nothing). With the switch off there is no check. Events has no waitlist; the only
public waitlist is Bookings', which always requires Turnstile.
`TierPublic` carries `remaining` and the viewer's `held` count. `GET /events/me/tickets`
lists the member's tickets; `GET /events/me/tickets/{id}` adds `qr_token`, a signed
token (`BT1.<code>.<tag>`, no personal data) to render as the QR code;
`POST /events/me/tickets/{id}/cancel` cancels an unused ticket before the event
starts and puts the seat back on sale. `TierInput.id` updates an existing tier in
place; tiers with tickets issued cannot be removed or shrunk below their valid tickets.
Issuing tickets writes a `ticket.issued` outbox row for the buyer's notification.

### Events paid tiers (N4b, ADR-0027)

A paid tier makes the same call return an order with `status: "pending_payment"`,
`payment_required: true`, `tickets: []`, `payment_expires_at` and `checkout_url`
(Stripe test-mode Checkout; null when the organiser's staff record the payment by
hand through `POST /events/org/orders/{order_id}/manual-payments`). The stock is held
until the hold (`EVENTS_ORDER_HOLD_MINUTES`, default 30) ends. All five fields are
additive and default to the free-order values (`confirmed`, false, null).
An optional `Idempotency-Key` header makes a retry return the same order (same key,
different items: 409). `GET /events/me/orders/{order_id}` (the owner only, else 404)
returns the order for polling after checkout: `confirmed` with its tickets once the
payment is captured, `expired` when the hold ran out, `refunded` after a full refund.
A payment that arrives after expiry is refunded in full and issues nothing. Paid
tickets cannot be self-cancelled (409); a refund through the payments core
(`POST /events/org/orders/{order_id}/refunds`) cancels them. The settlement report gains
`online_payments` (orders paid, pending, collected and refunded, next to the payments
ledger's own totals and a `reconciled` flag), an `online_ledger_mismatch` discrepancy
and `online_collected_minor` on the overview rows.

### Events door admission (E2)

`POST /events/manage/{listing_id}/admissions` (organiser access, that organiser's event
only) admits a ticket from `{code, idempotency_key?}`; `code` is the scanned QR token or a
typed ticket code. 200 returns the holder, tier and who admitted it; repeating the same
`idempotency_key` replays that success (`repeat: true`). Any other second scan, a cancelled
ticket or another event's ticket is 409 (`Already admitted at HH:MM by <name>`); an unknown
code is 404. `GET /events/manage/{listing_id}/manifest` returns every valid ticket with its
holder, tier and admission time plus `issued`, `admitted`, `waiting` and `cancelled` counts.
A buyer's name (and on the desk, phone and email) is read from the order's contact when it has one (#1986 slice 4): a contact's edited name shows at once, and an erased contact shows no name, phone or email at all (never the order's own copy). Holder names on the door, the manifest and the attendee list follow the same rule. Response shapes are unchanged; orders with no contact (unverified accounts, organisers without an organisation) show their own copy as before.
Each admission writes a `ticket.admitted` row to the listing's activity history, and the
member's ticket carries `admitted_at`; used tickets cannot be cancelled.

### Events outlet cash (E3)

Organiser admins and owners (the door-admission gate; plain members are refused because
they would handle cash) sell for cash. `GET /events/manage/{listing_id}/outlet` returns tier
stock, the caller's till and recent outlet sales. `POST .../outlet/till`
(`{opening_float_minor}`) opens the caller's till for the Grenada day (one per staff member,
event and day; 409 if already opened) and `POST .../outlet/till/close` (`{counted_minor, note?}`)
closes it, returning expected cash and the difference. `POST .../outlet/sales`
(`{items, amount_collected_minor, buyer_name?, buyer_phone?, idempotency_key?}`) issues tickets
against the same inventory as online claims and returns the tickets with QR tokens;
`amount_collected_minor` must equal the price total, a till must be open, and a repeated
`idempotency_key` replays the original sale (`repeat: true`). `GET .../outlet/sales/{order_id}`
reprints a sale. Outlet buyers need no account (tickets have no `user_id`); the per-account limit
does not apply. Another organiser's event is 404.

### Events settlement (E4)

`GET /events/manage/{listing_id}/settlement` (organiser admins/owners; another organiser's
event is 404) returns tickets by channel (`online`, `outlet_cash`: `issued`, `claimed`,
`admitted`, `waiting`, `cancelled`, `refunded`, `value_minor`, plus cash taken), per-tier
stock, every till with expected, counted and difference, cash totals and `discrepancies`
(`till_short`, `till_over`, `till_open`). `GET .../settlement.csv` downloads the same report
as CSV. `GET /events/manage/settlement` returns one summary row per ticketed event:
`issued` (every ticket, refunded and cancelled ones included; unchanged), `claimed` (valid tickets
only: `issued` minus `cancelled` minus `refunded`, the active count the organiser Overview
headlines), `admitted`, `cancelled` and `refunded` (additive; `refunded` is a separate status from
`cancelled`, so the three never overlap).

### Events cancel, postpone and refund (E5)

`POST /events/manage/{listing_id}/cancel` (`{confirm: true}`) cancels a published event and all
its valid tickets (`tickets_cancelled` in the response) and notifies going, saved and
ticket-holding members through the outbox. `POST .../postpone` (`{starts_at, ends_at}`) moves a
published event to future times and keeps tickets valid. `POST .../tickets/{ticket_id}/refund`
(`{amount_minor, method: "cash"|"bank", reference?}`, 201) records a manual refund for an outlet
cash ticket: 409 for online tickets (free), free tickets, amounts above the price, a bank refund
without a reference, a ticket already refunded or cancelled by its holder, or a used ticket unless
the event was cancelled. Ticket `status` can now be `refunded`; refunded tickets are not
admitted. The settlement report lists `refunds` and per-channel `refunded`/`refunded_minor`.

### Events organiser orders (org zone)

`/events/org/*` acts for the organisation in `X-Barrels-Organisation` (account or Events app
session, `events` entitlement). Each route needs an organisation-bound Events key (ADR-0044),
held by owners and admins and by members through a grant: orders `events.settlement.view`,
attendees `events.door.scan`, manual payment `events.tickets.sell`, refund
`events.refunds.issue`, order cancel `events.orders.cancel`, event cancel `events.listings.cancel` (plus `events.listings.cancel_refund` for members, or `events.ops.refunds` for staff, when the event has paid online sales, whatever `refund` says; #3505). Another organisation's event or
order is 404. The order detail carries the buyer's account email (owner-approved); lists carry none and use `PaginatedResponse`.
`GET /events/org/events/{id}/orders` (`status`, `page`, `size`), `GET .../attendees` (`status`,
`tier_id`) and `GET /events/org/orders/{id}` (with `refund_status`) read the desk.
`POST /events/org/orders/{id}/manual-payments` (`{method: "cash"|"bank_transfer", reference?}`,
`Idempotency-Key` required, 201) records money received for a `pending_payment` order on the manual
rail and issues its tickets at once. `POST .../refunds` (`{amount_minor?, reason}`,
`Idempotency-Key` required) hands money back through the payments core. Both replay the first
answer with `Idempotency-Replayed: true`.

Refund choice: cancelling takes `refund`: `full`, `none` or `follow_policy`.
`POST /events/org/orders/{id}/cancel` (`{reason?, refund, initiated_by}`, `refund` default
`follow_policy`, `initiated_by` default `organiser`) cancels one order. An organiser-initiated cancel
under `follow_policy` is refunded in full. Only `initiated_by: buyer` applies the event's refund terms
(`refund_policy`, `refund_cutoff_hours`, `cancellation_fee_type`/`cancellation_fee_value`): `no_refunds`
keeps the money; inside the cutoff (the event's own `refund_cutoff_hours`, NULL =
`EVENTS_REFUND_CUTOFF_HOURS`, default 48) it is kept; otherwise the fee is kept (`fixed`: per paid ticket
cancelled, capped at what those tickets cost; `percent`: a whole percent of the refundable amount left
on the order) and the rest is refunded in one refund. An organiser who keeps money (`refund: none`, or
any kept amount) must send a non-empty `reason`, or the cancel answers 422 and changes nothing. A
partial refund leaves the tickets cancelled and the order `confirmed` with `refunded_minor` below
`collected_minor`; `cancellation_fee_kept_minor` on the order shows what was kept. The activity row
records `initiated_by`, `refund_minor` and `fee_minor`. Outlet cash orders cancel only with `none`. Listing read schemas (`ListingDetail`,
`ManagedListing`) carry the terms, with `refund_cutoff_hours_effective` resolved; `ListingUpsert`
takes them (omitted keeps the stored value). Once a paid order exists, a stricter change (a
`no_refunds` policy, a longer cutoff, a higher or new fee, or a fixed/percent switch unless the fee
becomes 0) is refused with 409; loosening is always allowed.
`POST /events/org/events/{id}/cancel` (`{confirm, refund}`, default `follow_policy`: paid online
orders are refunded in full, unpaid holds released) cancels an event. The legacy
`POST /events/manage/{id}/cancel` takes the same optional `refund` (accepted and ignored: an event cancel
is always refunded in full), and
saving a listing as cancelled cancels it the same way (every buyer refunded in full). Event cancel reports `orders_refunded`
(manual rail, settled inline), `orders_queued` (provider rail), `orders_kept`, `orders_released`,
`refunds_failed` and `orders_pending` (an earlier refund of the order is still waiting for the
payment provider: not failed, not queued again).

Provider-rail (card) refunds are never sent inside a request (one may wait per order; a second is 409, and the buyer email is shown to org admins/owners only): they are queued on the outbox topic
`events.order_refund_requested` and sent with retries; the refund id is derived from the order and
the request, so a retry cannot refund twice. Follow it on the order's `refund_status`
(`none`, `queued`, `partial`, `refunded`, `failed`).

### Events staff path (ADR-0050)

The same `/events/org/*` routes also accept Barrels staff who hold a global staff key through a
role (never implied for a superuser): orders list and detail `events.ops.settlement`, attendees
`events.ops.door`, manual payment `events.ops.till`, refund `events.ops.refunds`, order cancel `events.ops.cancel` (#3424; a cancel that refunds money also needs `events.ops.refunds`, members `events.refunds.issue`, else 403),
event cancel `events.ops.listings`. A member holding the organisation key is a member call;
otherwise the staff path applies and an unknown organisation or missing staff key gives the member
path's own answer (404, or 403 for a member without the key). Suspended organisation or `events`
entitlement off is 403. Every staff key except `events.ops.door` needs a session that passed
two-step verification (403), whatever `AUTH_PRIVILEGED_MFA_MODE` says. Staff see the buyer email
(each read is logged with ids only). Staff writes are limited per user and key (refunds, cancels
20/minute; till 120/minute; 429). `ActivityEntry.actor_capacity` is `member` or `staff`; staff
rows show as "Barrels staff" with a nil actor id. Staff pick work with
`GET /events/admin/events` (`from`, `to`, `q`, `organiser_id`, `page`, `size`) and
`GET /events/admin/organisers` (`q`): ids, names, dates and status only, any `events.ops.*` key,
two-step verification unless the only key is `events.ops.door`. Staff keys count only from live ALL-scope role assignments or plain role links (SELF/DEPARTMENT give none), and the caller needs `app.events.access`. A staff event cancel with `refund` other than `none` also needs `events.ops.refunds` (403). Staff reads are limited to 120/minute per user and key. The pickers list only active organisations with the `events` entitlement, and draft listings only to holders of `events.ops.listings` or `events.ops.settlement`. Staff end dates are not built yet:
only permanent staff roles are supported.

## Platform foundations (PF-series, 2026-10-20)

Shared APIs for every Barrels app. Zones follow ADR-0025.

- **Public sites** (PF1): see [Public forms](#public-forms). Organisation routes of
  products require the organisation's entitlement (`org.organisation_app`, keys in
  `src/organisations/entitlements.py`: `bookings`, `rewards`, `contacts`); a missing
  entitlement answers 403 after membership is proven.
- **Organisation API keys** (PF5, ADR-0029): `/organisations/org/api-keys` (list,
  create, `{key_id}/rotate`, `{key_id}/revoke`), `/organisations/org/api-key-scopes`,
  `/organisations/org/key-info` and superuser `/organisations/admin/api-keys`. The
  secret `bk_<prefix>_<random>` is returned once; only its SHA-256 is stored. Keys
  authenticate with `Authorization: Bearer bk_…`, never as a user, and carry scopes
  `<product>.<read|write>`. Selected organisation routes accept either a signed-in
  member or a key (`organisations.api_key_auth.org_or_key`; a `bk_` bearer takes the
  key path, other errors keep their order for members): the bookings reads under
  `/bookings/org/` (`bookings.read`), `GET /rewards/programs` (`rewards.read`) and
  `POST /rewards/redemptions/confirm` (`rewards.write`). A key acts on its own
  organisation only (the organisation header is ignored), needs the scope and the
  organisation's entitlement (403), and a revoked or expired key is 401.
- **On-site push agents** (#1314, #4652). With `ORG_PUSH_AGENTS_ENABLED` off,
  only device listing and revocation remain available. Other push agent routes
  return 404. Unknown request body fields are ignored, so a device cannot set its
  own binding.
  - `POST /organisations/admin/push-agents/pairing-codes` needs
    `organisations.push_agents.pair` and fresh step-up. It shows a single-use
    `bpc_…` code once (one hour by default, at most 48 hours). Include both
    `purpose` (`station_readings`) and `binding_id` (station id) or neither. A code
    with a purpose starts with `bpcs_`: a release from before purposes refuses it.
    A station id is a letter or digit followed by up to 63 letters, digits, `.`,
    `_` or `-`; anything else gives 422.
  - `GET /organisations/admin/push-agents/pairing-codes` needs `.read`. It lists
    unused, unexpired, uncancelled codes by id, organisation, label, purpose,
    binding, `created_by_user_id`, creation and expiry. It never returns a code
    or hash. Both lists take `organisation_id`, `page` and `size`.
  - `POST /organisations/admin/push-agents/pairing-codes/{code_id}/cancel` needs
    `.revoke` and fresh step-up. It returns `id` and the original `cancelled_at`
    even on retry (409 used, 404 unknown). The code's `expires_at` moves to that
    moment, unless it was earlier.
  - `POST /organisations/public/push-agents/pairings` accepts only `code` and
    optional `agent_version`. It returns the fixed purpose and binding and shows
    the `bdt_<prefix>_<random>` device token once. Only SHA-256 hashes are stored.
    Pairing allows 10 attempts a minute per address (401 unknown, 409 used,
    410 expired or cancelled, 403 suspended organisation).
  - `POST /organisations/public/push-agents/heartbeats` takes
    `Authorization: Bearer bdt_…`. An agent may report `pending_count` (0 to
    1,000,000) and `oldest_pending_at` (at most ten minutes ahead, written like the time
    of a [station reading](#raw-station-readings)).
    Omission preserves each value and explicit null clears it. A heartbeat
    that arrived before the stored one and finishes later is accepted and changes
    nothing. Missing, unknown,
    expired or revoked tokens give 401 and the agent stops. Limits are 120 a
    minute per address before checking the token and 6 a minute per device.
  - `GET /organisations/admin/push-agents` (`.read`) shows the device's purpose,
    binding, `last_heartbeat_at`, both backlog fields and `last_upload_at`
    (updated after a [station upload](#raw-station-readings)). Only the token prefix is visible.
    `POST /organisations/admin/push-agents/{device_id}/revoke` is idempotent and
    needs `.revoke` and fresh step-up.
- **Membership grants** (ADR-0044 S3, `organisations/team.py`): org-zone routes under
  `/organisations/org`: `GET /role-bundles` (entitled products; `grantable` for the
  caller), `GET`/`POST /members/{membership_id}/grants` (live grants; grant with
  optional UTC `expires_at`), `POST /grants/{grant_id}/revoke`, and admin-only
  `GET /members/{membership_id}/issued-grants`. Entry needs some entitled product's
  `team.manage` key (owner and admin implicitly); the grant rules (hold the bundle,
  no self-grant and no revoking one's own grant, both 403; expiry cap 422; duplicate
  or lost race 409) live in
  `grants.py`. For grant-only bundles an organisation owner with a two-step
  account session can grant or revoke the bundle without holding it. This gives
  the owner no access to pass records. Responses carry display names, never emails. Removing a member also
  revokes live grants they issued, transitively, and so does a demotion (#527). Revoking
  a grant ends the downstream grants that lose support from an owner or admin, and the
  response's `cascaded_revocations` counts them (409 above 200 roles, nothing ended).
  Revoking a team grant can end the grants its holder issued. Member grant
  lists show only products whose `team.manage` the caller holds. A grant whose giver is no
  longer an active member is listed with `active: false` and `inactive_reason:
  "granter_inactive"` (#1501): it gives no access while paused, and it does not lift the
  grantor's expiry ceiling. Each bundle carries a
  human `label` and `description` (`role_bundles.BUNDLE_COPY`). `GET /team/members`
  (team managers) is the paginated roster of active members: membership id, display
  name, org role, `is_self` (the row is the caller's own) and live grants limited to
  the products the caller manages, each with `granted_by_name` (the giver's display
  name), no emails. `GET /team/me` (any member) returns the caller's org role, the products
  whose `team.manage` they hold and `is_admin_or_owner`.
  These team routes, and member removal (`DELETE /{organisation_id}/members/{id}`), also
  accept an Events app token (`EventsOrg*` dependencies); any other app's token is 401.
  Removal depends on the sign-in (issue #815): an account session removes the membership
  from the organisation (204); an Events app session ends only that person's Events access
  in that organisation and answers 200 with `scope: "events"` and the counts. The
  membership, other organisations and the account-level Events sign-in stay.
- **Feature flags** (PF7, ADR-0020): superuser `/feature-flags/admin` (CRUD,
  `/admin/stale`) and `GET /feature-flags/org/evaluate` and `/feature-flags/me/evaluate`,
  which return only flags marked exposed. `GET /feature-flags/public/evaluate?keys=a,b`
  is the unauthenticated variant for static sites (at most 20 keys, rate limited,
  `Cache-Control: public, max-age=30`; 600/minute per IP): callers must cache it (Next
  `revalidate` ~60 s) rather than call per visitor, and treat 429 or any error as flag
  off (fail closed). Anonymous subject, so only environment and
  `everyone` rules can be on; unknown and non-exposed keys are absent.
- **Rewards earn sources, Passport and achievements** (PF8/PF9, ADR-0030): programmes take
  a `qualifying_source_type` from the catalogue in `src/rewards/sources.py`.
  Organisation routes under `/rewards/org/...` manage venues, trails, stops,
  achievements, programme pause and resume, entries and redemptions;
  `GET /rewards/org/venues/{id}/qr-token` issues the rotating venue code. These
  organisation routes, `/rewards/programs` and `/rewards/redemptions/confirm` accept a
  full account token or the account app's own session (account.barrels.gd, ADR-0057,
  #2272 slice 3) for an active member; other apps' tokens get 401, and membership, role,
  suspension and the `rewards` entitlement are checked as before. Account
  routes: `POST /rewards/me/check-ins` (one per venue per Grenada day, real-world
  only), `GET /rewards/me/passport`, `/me/achievements` and `/me/streak`.
- **Rewards social layer** (PF10, ADR-0030): every route answers 404 until its flag
  (`rewards-leaderboards`, `rewards-challenges`, `rewards-gifting`) is on; gifting also
  needs `REWARDS_GIFTING_ENABLED`, refused in production. Opt-in boards:
  `PUT|DELETE /rewards/me/leaderboard-opt-ins/{scope_kind}/{scope_id}` (withdrawal is
  never flagged), `GET /rewards/me/leaderboards/{scope_kind}/{scope_id}` (action counts
  only, max 50 rows, empty below 10 participants) and `GET /rewards/org/leaderboard`.
  Challenges: `/rewards/org/challenges` (create, pause, resume) and
  `GET /rewards/me/challenges` (collective totals, no identities). Gifting:
  `POST /rewards/me/gifts`, `GET /rewards/me/gifts/sent|received`,
  `POST /rewards/me/gifts/{id}/reverse` (passport souvenirs, never ledger entries).
- **Payments core** (PF4, ADR-0027, Stripe test mode only): organisation routes under
  `/payments/org/...` (intents, manual payments, refunds, balance; `payments`
  entitlement and one organisation key per action, held by owners and admins; `POST /payments/org/intents` refuses `source_type`
  values owned by another domain, `bookings.deposit` and `events.order`, with 422, and the manual-payment and refund routes refuse an intent of those
  source types with 409 (use that product's own routes);
  `POST /payments/org/intents/{intent_id}/refunds` requires an `Idempotency-Key` (400
  without): the same key and body replays the first answer with
  `Idempotency-Replayed: true`, the same key with another body or another payment is
  409, and the refund id is derived from the organisation and key, so the provider
  gets the same `refund-<id>` key and a retry after a lost answer never refunds twice);
  signed provider callbacks at
  `POST /payments/public/webhooks/{provider}` (idempotent through the ledger, hidden
  from OpenAPI). Stripe Connect for New Zealand businesses (ADR-0027, test mode; the
  business is the seller, charges are direct charges on its connected account):
  `GET /payments/org/connect` (status; reads Stripe, `synced` false when it could not),
  `POST /payments/org/connect/onboarding-links` (creates the account once, returns the
  hosted onboarding URL), `GET /payments/org/disputes` (disputes for the business; Barrels
  never answers them), and the Connect endpoint `POST /payments/public/webhooks/stripe-connect`
  (hidden; its own secret, events from connected accounts). Org routes need
  `payments.connect.manage` (owners and admins hold it). While the `payments-stripe-connect` flag is off for a business (story 5.5), the three org Connect routes and the fee route answer 404 with no Stripe call, a card payment is the platform charge as before Connect, and the Connect webhook acknowledges (200) its account and dispute events without applying them; payments already on its account are still applied. `POST /payments/admin/connect/accounts/{organisation_id}/platform-fee`
  (superuser, `payments.connect.fees`) sets Barrels' fee in basis points, New Zealand only, at most the platform cap.
  WiPay (Grenada, ADR-0027 amendment, 21 Nov 2026): a business's own
  account, `GET /payments/org/merchant-accounts` and `PUT /payments/org/merchant-accounts/{provider}`
  (organisation admin; secrets encrypted, never returned; 503 without the organisation secret keys; the PUT also needs a fresh "Confirm it's you" on the session, 403 `recent_sign_in_required` otherwise, #3672);
  A refund the business made in its WiPay dashboard is recorded with `POST /payments/org/intents/{intent_id}/wipay-refunds` (organisation admin, Studio session `bookings`, key `payments.refund`; body `amount_minor`, `wipay_reference`, `refunded_on`, `reason`; 201 with the refund; a repeat of the same reference is the same refund; 409 for another amount, day or payment and for a non-WiPay payment; 422 above what was captured or for a future day). WiPay has no refund API, so no provider call is made.
  the customer returns to `GET /payments/public/returns/wipay` (browser redirect, hidden from
  OpenAPI, 303 to the business's page, 400 when WiPay's hash does not verify); live checkouts need
  the owner's approval, `POST /payments/admin/merchant-accounts/{organisation_id}/{provider}/live-approval`
  (permission `payments.live.approve`; 409 before a verified sandbox payment). `POST /payments/org/merchant-accounts/wipay/test-checkout` (organisation admin; a 1.00 XCD sandbox checkout with no booking; its verified success records the sandbox proof, and it is the only sandbox payment in production; the customer returns to the business's studio settings page (`/studio/<slug>/settings?wipay_test=paid|cancelled`); 409 unless the account is sandbox). In production the sandbox takes no customer deposit; the browser return credits only in sandbox, and a live payment is credited only by the signed webhook. Superuser reconciliation, ledger, balances and payouts under
  `/payments/admin/...` (each ledger entry also carries `source_type`, `source_id` and a `description` label, null for older payments), including `reconciliation.csv`. The ledger is append-only. A payout
  needs a client-generated `request_id`: repeating it returns the first entry (no double
  payout), and reusing it for different details is 409.
- **Reliability and public booking** (PF2, ADR-0026): writes that create things accept
  `Idempotency-Key`; repeating a request with the same key and body replays the first
  answer (`Idempotency-Replayed: true`), the same key with a different body is 409.
  Public booking (`/bookings/public/{slug}/bookings` and
  `/bookings/public/bookings/{token}` with `/cancel`, `/reschedule`, `/ics`) uses it; the
  manage token is returned once and only its hash is stored. A booking with a reference
  gets the readable `<REFERENCE>-<secret>` (a 22-character secret, hash stored, compared
  in constant time; the reference alone opens nothing; #1952); older tokens and signed
  links keep working. The manage routes take an optional `business` (the public slug)
  that limits a readable token to that business's bookings, so the lookup stays within
  one business (#2218); without it, every business sharing the reference is checked. A booking sent with a
  signed-in account token links the organisation's contact to that account only when
  the account's verified email equals the booking email (case-insensitive); name and
  phone never link, and a contact already linked to any account is not changed
  (ADR-0058). Changing the account's email, or deleting the account, clears every
  link it holds. Organisation responses never show the account id, and the
  organisation's audit history records the link with no id and no actor. Not
  backfilled: past guest bookings join the account's list only after the person books
  while signed in with a verified matching email, or through the claim flow
  (`GET /bookings/me/claimable`, `POST /bookings/me/claim`, #2225). Known behaviour (owner decision, accepted): a guest booking made with the email
  of an already-linked contact appears in that account's list, and so does a guest
  record merged into a linked one. Side effects (emails,
  reminders) run through the transactional outbox (`platform.outbox`, drained by the
  worker every 30 seconds), which gives at-least-once delivery.
- **Organisation contacts** (PF3, ADR-0028): `/contacts/org/contacts` (upsert, list,
  get, patch, consents, merge, erase) and `/contacts/admin/contacts` (needs `contacts.admin.read`, held by every superuser). There
  are no public contact routes.

## Airport inspections (#1881)

`/api/v1/inspections/org/*`, described in
[inspections-reference.md](inspections-reference.md). A request that changes a
record names what the sender saw: publishing names the draft's `version` and
`revision`, a start names `template_version`, a finish names `answer_keys`, and
a finding raised by hand or a correction carries a `client_key`. A 409 of a
change may carry `code` and data beside `detail`.
Plan changes can send the plan's `state_key`. Plan and checklist creations
accept an optional `Idempotency-Key`. A finding that is read reports `can_solve`
and `can_mark_not_solved` for the signed-in person; the answer to a change
leaves both false.
Publishing needs `severity` and `fault_label` on every point that can fail,
solving a finding publishes `inspections.finding_solved`, and a change of its severity,
date or photos after an order was asked for publishes `inspections.finding_changed`,
and accepting it then publishes `inspections.finding_accepted`.

## Pagination

The standard helper is `src.pagination`:

- Query params: `page` and `size`.
- Defaults: `page=1`, `size=100`.
- Max size: `1000`.
- Response shape: `data`, `count`, `page`, `size`, `total_pages`.

Some older auth endpoints still use `skip` and `limit`. New list endpoints should use `get_pagination_params()` and `PaginatedResponse` unless there is a domain-specific reason not to.

## Health Endpoints

| Endpoint                          | Meaning                          | Expected response                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/utils/health-check/` | Liveness                         | JSON `true`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `GET /api/v1/utils/ready/`        | Database and bot check readiness | `{"status":"ready"}`, plus `"release":"<commit SHA>"` when the deploy sets `SENTRY_RELEASE` (the staging journeys read it to test the commit staging serves, #3063; a string, so the schema is unchanged), or 503 `{"detail":"Database unreachable"}`, `{"detail":"Database schema is behind this release"}` or `{"detail":"Not ready"}`. "Not ready" means the bot check configuration is incomplete: an enabled Turnstile switch has no `TURNSTILE_SECRET_KEY`, or in production `TURNSTILE_ENABLED` is not true or `TURNSTILE_SECRET_KEY` or `AUTH_TURNSTILE_SECRET_KEY` is unset, or in production either secret is a Cloudflare Turnstile test key (#2635; the emergency switch never waives that). The probe is anonymous, so the answer never names the setting; `scripts/production/render-env.py` names it at deploy time. While production runs with `TURNSTILE_EMERGENCY_OFF` true, the production requirement is waived and the 200 answer is `{"status":"ready","bot_check":"emergency_off"}` (the key is absent otherwise; every value stays a string, so the response schema is unchanged and only the route descriptions in `openapi.json` mention the bot check) |

Readiness returns the 503 as a response, not a raised exception, so expected not-ready probes are not reported to Sentry. Only database (SQLAlchemy and asyncpg, including connect-time errors), I/O, timeout and schema-revision failures map to 503; any other exception stays a reported 500 (including a failure to read the migration heads).

Deployment smoke checks currently use liveness. Operational diagnosis should use readiness when database access matters.

### Ingest freshness and email backlog (monitoring, 22 Nov 2026)

`GET /api/v1/monitoring/admin/freshness` (`monitoring.freshness.read`, superusers by
default; no default role holds the key). It is for staff and a future staff screen. It
is not an uptime monitor target: a signed-in token expires within about an hour. A token-free
check is proposed in a GitHub issue.

- `feeds[]`: `cap_feeds`, `opensky_flights`, `copernicus_marine`, `copernicus_cams`,
  `nasa_power`, `model_guidance`, `wis2box_publications`. Each has `status` (`fresh`, `stale`, `never`,
  `unknown` when telemetry is off or Redis is unreachable, `disabled` when its flag is
  off), `last_success_at` and `max_age_minutes`.
- `jobs[]` (28 Nov 2026): every scheduled worker job in `operational_metrics.JOBS`, with
  the same `status` values, `last_success_at`, `max_age_minutes` (about twice the job's
  schedule, so an hourly job can be down for a little over two hours, and a job that
  runs every five minutes for twenty minutes, before the probe goes red) and `alerts`. `alerts: true` means staleness turns `healthy` false; the rest
  are shown but never alert, so a daily cleanup going quiet does not page anyone. The
  alerting set is the jobs a customer would notice stopping: `enqueue_booking_reminders`,
  `expire_unpaid_bookings`, `expire_pending_bookings`, `complete_finished_bookings`,
  `sweep_booking_uploads`, `process_cap_jobs`, `send_notification_emails` and
  `expire_cap_alerts`. `never` and `unknown` are not failures: a fresh environment or a
  Redis flush leaves no time, which is not the same as a broken job. A failed run does not
  refresh the time, so a job that keeps failing still goes stale.
- `email_outbox`: `pending` and `stale_pending` count `email.send` and `email.deliver`
  rows. Overdue means more than `OUTBOX_STALE_MINUTES` past the planned try, so a mail that
  waits hours for its next try is only pending. `dead_last_window` counts the emails lost in
  `OUTBOX_DEAD_WINDOW_HOURS`: every try failed, or their useful time ran out; notification
  emails too. `dead_last_hour` counts those of the last hour and `lost_warnings` those of the
  window that carried a weather warning. An address the provider refused is not counted.
- `healthy` is true only when every enabled feed is `fresh`, no alerting job is `stale`,
  `stale_pending` is at or under `OUTBOX_ALERT_THRESHOLD`, no warning email was lost, and
  fewer than 5 emails were lost in an hour and fewer than 10 in the window. `telemetry_available:
  false` means the success times could not be read, so `healthy` is false.

`GET /api/v1/monitoring/admin/freshness/probe` is the token-free uptime check for
Better Stack. It takes `Authorization: Bearer <MONITORING_PROBE_TOKEN>` (a header, never a
query string) and answers 200 `{healthy: true, checked_at, failing_checks: []}` when
`healthy` above is true, or 503 with the same shape and failing check names such as
`feed:cap_feeds`, `job:enqueue_booking_reminders`, `telemetry`,
`email_outbox.stale_pending`, `email_outbox.lost_warnings`, `email_outbox.dead_last_hour`
or `email_outbox.dead_last_window`. A missing or wrong secret gets 401, an unset secret 404,
and more than 60 calls a minute from one address 429. It carries no counts or recipients.

Success times are written to Redis (`telemetry:v1:<env>:feed-success` for feeds,
`telemetry:v1:<env>:job-success` for jobs, the latter from inside `record_job`) only when
`TELEMETRY_ENABLED=true`. Counts and times only: no recipients, payloads or error text.

The job checks sit alongside Sentry Crons, which alerts on a missed run of its own
(`SENTRY_CRONS_ENABLED=true` in production, and the worker gets a DSN). They exist so job
health is in the platform's own report, visible to staff without a Sentry login and
covered by the Better Stack monitor already pointed at this probe, and so the check
survives a change to the Sentry plan. The Better Stack worker heartbeat is a different
thing again: it notices the worker being down, not one job failing.

## Phone app error intake (monitoring, 30 Nov 2026, #1703)

`POST /api/v1/monitoring/public/client-errors` (`monitoringReportClientError`) is the
public, anonymous, cookie-less intake for errors the phone apps catch (Scanner first; `events-scanner` from #2851).
Body is strict JSON (`extra` refused): `app` (`ClientErrorApp`: `printix` or `events-scanner`), `area` (short code), `error_class`
(class name), optional `digest` (hex) and `release`, `occurred_at` (within the last 24 h,
not in the future), `count` (1 to 50 coalesced repeats), optional `id` (8 to 64 letters, digits or dashes, chosen by the app once per queued report and reused on every retry). Over 2 KB is 413, a broken rule
is 422 with no echo, 30 a minute and 300 an hour per address is 429 (the shared
`{error}` or `{detail}` rate-limit body), and a report that passes answers 204. It goes to Sentry with only the tags `app`, `area`, `error_class`,
`digest` and `release` (ADR-0037), or only logs its arrival when Sentry is not configured.
Additive: no existing route changes.

A repeated `id` that was already forwarded answers 204 without forwarding or spending budget again (remembered in Redis for 25 h; with no Redis nothing is de-duplicated).

Sentry forwarding is capped across all addresses: `MONITORING_CLIENT_ERROR_FORWARD_PER_HOUR`
(default 600) reports an hour, counted in Redis in a fixed hour window. Half of it is reserved evenly per app (`ClientErrorApp`); the rest is a pool all apps share, so one noisy app cannot use another app's reserve. Above the cap a
report is not sent and answers 202 (accepted, not forwarded; the app keeps it and retries), and a dropped count is kept in Redis. Forwarding
needs Redis: with no `REDIS_URL`, or with Redis not answering in time, reports are not
forwarded (fail closed), and the API answers 202. With no Sentry configured it answers 204 and only logs. A clock up to five minutes ahead
of the server is accepted for `occurred_at`.

## Rewards (Barrels ID)

Stamp cards funded by organisations; non-monetary, non-transferable. Domain
rules: `apps/api/fastapi/src/rewards/AGENTS.md`.

| Endpoint                                                                                            | Authentication                                                    | Contract                                                                                                  |
| --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/rewards/me`, `/me/entries`, `/me/badges`, `/me/tickets`                                | Any active account                                                | Cards with SQL-computed balances; history; derived trust badges; the account's Events tickets (read-only) |
| `POST /api/v1/rewards/me/redemptions`, `/me/redemptions/{id}/cancel`                                | Any active account                                                | Hold a full card behind a one-time code; cancel an open redemption                                        |
| `GET/POST /api/v1/rewards/programs`, `PATCH /programs/{id}`                                         | `X-Barrels-Organisation`; list for members, write for admin/owner | Configure the organisation's stamp card                                                                   |
| `POST /api/v1/rewards/redemptions/confirm`                                                          | `X-Barrels-Organisation`, any member                              | Staff confirm a customer's code (other organisations' codes 404)                                          |
| `/api/v1/rewards/admin/programs`, `/admin/adjustments`, `/admin/flags`, `/admin/flags/{id}/resolve` | Superuser or `rewards.manage`                                     | Read all programmes, audited adjustments, velocity review flags                                           |

## Bookings (ADR-0024)

Shared, organisation-scoped appointments for every app and client site.
Frontend-agnostic: UTC times with the profile's IANA `timezone`, money in minor
units with `currency`, no HTML, links to a business's own pages only from profile
settings. Domain rules: `apps/api/fastapi/src/bookings/AGENTS.md` and `docs/api/bookings-reference.md`.

| Endpoint                                                                                                                            | Authentication                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Contract                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/bookings/me/organisations`                                                                                             | Account token or the bookings app session (other apps 401); no organisation header                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | The caller's active memberships in active organisations entitled to `bookings`: `id`, `name`, `slug`, `role` (`owner`, `admin` or `member`) only, ordered by name; `[]` when none. Feeds the studio organisation picker                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `POST /api/v1/bookings/me/organisations`                                                                                            | Account token or the bookings app session with `app.bookings.access` (other apps 401); verified email; `Idempotency-Key` required (replays with `Idempotency-Replayed: true`); Turnstile inside the handler, always enforced outside local; 3 a visitor address an hour (429); 404 while self sign-up is off (flag `bookings-self-signup`, or `BOOKINGS_SELF_SIGNUP_ENABLED` while the flag has no row)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Creates the caller's business (ADR-0066): closed for booking and unlisted, a 30-day trial (`trial_ends_at`), the owner, starter services from `template` (`null` for none). One self-created business per account (409). Body: `name`, `business_type`, optional `town`, `template`, `turnstile_token`. Answers `BookingSignupReceipt` (201)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `GET /api/v1/bookings/admin/listing-reviews`                                                                                        | Barrels staff with `bookings.listing.approve` (403 otherwise); no organisation header                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Staff queue of business listings (ADR-0066), oldest business first, paged with `page` and `size`: `queue=pending` (default; listed and not approved), `approved`, `flagged` (owner left, or the sign-up name was refused for email) or `all`. Answers `BookingListingReviewList` of `BookingListingReview` (now with `sender_name_flagged_at`, and `on_home_page` with `not_shown_reasons`: whether the business meets every condition of the public home page list and, if not, which fail)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `GET /api/v1/bookings/admin/businesses/{organisation_id}/listing` · `POST …/listing/approve` · `POST …/listing/withdraw`            | Barrels staff with `bookings.listing.approve`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | One business's listing review; approve and withdraw are audited and answer 409 on a repeat. Approval gates only the public home page list                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `GET /api/v1/bookings/me/business-templates`                                                                                        | Account token or the bookings app session with `app.bookings.access`; no organisation header                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | The fixed starter templates (`BookingStarterTemplate`): key, label, business type and suggested services with `price_minor` (XCD minor units). Never a deposit or a policy. Keys: `hair-salon`, `barber`, `braids-locs` (hair); `nails`, `lashes-brows`, `massage-spa`, `makeup-artist`, `waxing-threading`, `skincare` (beauty); `fitness-coach`, `tutor`, `tour-operator`, `photographer`, `blank`. New keys are additive (clients must render any key they get); the same keys are accepted as `template` by `POST /me/organisations`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `GET /api/v1/bookings/me/bookings?upcoming&cancelled&page&size`                                                                     | Full account token (awaiting approval allowed, no privileged MFA gate) or the account app's session with app access (`OwnAccountAnyUser`; other apps and deactivated accounts 401); no organisation header; 60 a minute (429)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | The caller's bookings with every business whose contact is linked to the account, paged in SQL (`count`, `page`, `size`). `upcoming` true: starting now or later, soonest first; false: earlier, newest first; omitted: all, newest first. `cancelled` true: only cancelled bookings; false: every other status; omitted: all. Each row: `id`, `reference` (the business's short booking reference, such as `SAL-1001`; null for a booking made before references existed), `status`, `starts_at`, `ends_at`, `service_name`, `business_name`, `business_slug`, `payment` (`BookingPaymentSummary`, null when nothing was due at booking) and `manage_url` (a signed link to the booking's manage page on the bookings app, null once it lapses a week after the booking ends or the stored token was cleared; minted per read, not stored). No stored manage token, notes or other customers' details                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `GET /api/v1/bookings/me/claimable?page&size`                                                                                       | The account app's session or an account token with the usual MFA rules (`OwnAccountUser`; other apps 401); no organisation header; 30 a minute per account (429); 403 `email_verification_required` while the email is unverified                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Guest bookings the caller can claim, past or upcoming (no time filter; ADR-0058 decision 1, #2225): bookings made under the caller's verified address, whose business contact has the exact hash of the account's VERIFIED email and is held by no account (not linked, erased, unlinked by an email change, left by a deleted account, or tombstoned for an erased account). Never matched on name, phone or the variant form. Newest first, paged (`count`, `page`, `size`). Each row: `id`, `status`, `starts_at`, `ends_at`, `service_name`, `business_name`, `business_slug`. No address, name, phone or manage link                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `POST /api/v1/bookings/me/claim` (`booking_ids`, 1 to 100)                                                                          | As above; 10 a minute per account (429); 403 `email_verification_required`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Links the business contacts behind the bookings to the account, so they show in `GET /bookings/me/bookings` (the business's other bookings under the same address follow). Answers 200 with `results` (one `{booking_id, outcome}` per distinct id in first-occurrence order: a repeated id answers once, so `[A, B, A]` returns two results and a client must pair by `booking_id`, not by position) and `claimed`. Outcome `claimed`, `already_claimed` (idempotent repeat, nothing changed) or `not_claimable` (no reason given: another person's booking, an unknown id, a contact held by an account, erased or unlinked by an email change all answer the same). Never relinks or merges. Audited: a value-free `link_account` marker on the business contact (no actor) and one `claim_guest_bookings` entry on the account                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET /api/v1/bookings/me/businesses/{slug}/choices`                                                                                 | Account token or the bookings app session (other apps 401); no organisation header; 60 a minute (429); unknown or switched-off slug 404                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Prefill for the signed-in person's next booking with one business, from their own linked bookings only (the My bookings rule, ADR-0058): `phone` (the number the business holds for them, else the account's, else null) and `recent` (up to three distinct services, latest first, each with `service_id`, the `provider_id` used last and `last_booked_at`, which is that booking's start time; only pending, confirmed and completed bookings count, so cancelled (declined and expired included), no-show and unpaid-deposit ones are left out). Nothing about other customers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET/PUT /api/v1/bookings/org/profile`                                                                                              | `X-Barrels-Organisation`; read for members; PUT needs a member holding `bookings.profile.update` (owners and admins hold it; a member needs the role bundle `bookings-profile-update`), and also `bookings.payment_settings.update` (bundle `bookings-payment-settings-update`; in no default bundle) when it changes a payment field (`deposit_payment_link`, `deposit_instructions`, `deposit_collection`, `deposit_mode`, `deposit_percent`, `deposit_fixed_minor`, `deposit_min_price_minor`, `deposit_non_refundable`, `deposit_hold_minutes`, `payment_at_booking`, `late_fee_minor`, `late_grace_min`, `cancel_cutoff_hours`, `requires_confirmation`, `pending_expiry_hours`, `booking_policy`, `currency`, `manage_url_template`, `notify_email`, `enabled`) or moves an existing `public_slug`, compared with the stored profile (403 otherwise), and then a fresh "Confirm it's you" on the session (`POST /auth/users/me/confirm` within `AUTH_STEP_UP_MAX_AGE_MINUTES`; 403 `recent_sign_in_required` otherwise, #3618) | Public slug, timezone, currency, step, lead time, horizon, cancellation cutoff, confirmation rule, notification email, `manage_url_template` (HTTPS, contains `{token}`), optional customer contact options `contact_phone` (stored E.164), `contact_whatsapp` (stored as digits), `contact_instagram` (stored as the handle; an instagram.com profile address is reduced to it), `contact_email` (blank clears; a malformed value is 422), `listed` (show on the home page; off by default; a card shows only while the business is enabled, entitled to `bookings`, in an active organisation and has an active service; left out keeps the stored value), `category` (short, the home page filter chip), `short_description` (one line, up to 160 characters) and `city` (blank clears these three text fields; left out keeps them), `brand_color` (`#rrggbb`, blank clears; the mail falls back to navy when too pale) and `logo_file_id` (a completed `booking-logo` upload of this business, else 409; null clears: the old file stops opening within about an hour and is deleted within 25 hours), `cover_file_id` (a completed `booking-cover` upload of this business, the wide photo of the home page card and storefront, else 409; null clears: the old file stops opening within about an hour and is deleted within 25 hours; left out keeps it), `business_type` (one of `beauty`, `hair`, `health`, `fitness`, `auto`, `home_services`, `lessons`, `professional`, `tours`, `events`, `other`; null clears it; anything else 422; left out keeps it), `payment_at_booking` (`deposit`, the default: each service's own deposit; or `full_price`: the service price by card, only while the platform has a Stripe test key and the organisation holds `payments`, otherwise it acts as `deposit`; left out, the stored value is kept), `deposit_mode` (`none`, the default: no business rule; `percent` with `deposit_percent` 1 to 100; or `fixed` with `deposit_fixed_minor` above 0; a service's own deposit still wins when above 0; 422 when the mode's amount is missing or cleared, left out keeps the stored rule; the deposit rounds up to whole currency units and never exceeds the price), `deposit_min_price_minor` (the lowest service price, in minor units, that takes the business rule; null, the default, is no minimum; a service's own deposit is not affected; left out keeps it), `deposit_non_refundable` (default false: a paid deposit on a booking the business has confirmed is kept on cancellation, by the customer or by the business without a refund choice; a request cancelled before confirmation is refunded; a move keeps it with the booking; a declined booking is still refunded; each booking keeps the terms it was made on, and `BookingPublicDetail` and `BookingStudioDetail` carry them as `deposit_non_refundable`; left out keeps the profile value), `booking_policy` (plain text up to 1000 characters, never HTML: line endings become `\n`, control characters are dropped, blank clears it, over 1000 characters is 422; left out keeps it), `about` (what the business says about itself: the same plain-text rule and 1000-character limit as `booking_policy`; blank clears it, left out keeps it; shown above the services on its public page), `pending_expiry_hours` (1 to 168; null means a request expires only at its start time; out of range 422; left out keeps it; default 24) and `max_open_per_customer` (1 to 20, default 3; out of range or null 422; left out keeps it), `reminder_lead_hours` (hours before the appointment the reminder email goes out: 2, 12, 24 or 48, default 24; anything else 422; left out keeps it; a booking already reminded is not reminded again after a change); slug taken by another organisation 409, a new or changed slug that is a platform reserved name 422, and `businesses` (the home page listing path word) 422 (the slug the profile already has is kept even if it was reserved later, so its other settings still save); a business that signed itself up (ADR-0066) gets 409 with `code` `SETUP_INCOMPLETE` and `missing` (checklist keys) when it sets `enabled` from false to true before its setup checklist is done; a business Barrels set up, or a save that keeps it open, is never refused; `deposit_collection` (`online` default, or `business`: the customer pays the deposit to the business by hand, display only, no payments entitlement), `deposit_instructions` (plain text, 500), `late_fee_minor` and `late_grace_min` (0 to 240); all four kept when left out; `deposit_hold_minutes` (1 to 10080; null means 30; a Stripe checkout is held at most 120 whatever is stored; left out keeps the stored value); `deposit_payment_link` (https, no login, the default port 443 only, at most 2000 characters; a new link on a host outside `PAYMENTS_PAYMENT_LINK_HOSTS` is 422 naming the accepted providers (a host that is not plain labels, and any backslash, are refused too); a re-sent stored link is kept; blank clears). Responses carry `payment_link_host_allowed` (false when the stored link fails the check: it is never offered to customers, the deposit takes no online route, and Studio should ask the business to replace it) |
| `GET /api/v1/bookings/org/setup-checklist`                                                                                          | `X-Barrels-Organisation`; read for members                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `BookingSetupChecklist` (ADR-0066 item 3): `items` in order `services` (an active service), `hours` (an active provider with working hours who offers an active service), `contact` (a phone, WhatsApp, Instagram or email), all required, then `branding` (a logo or colour, optional), each with `done` and `required`; `missing` (required items not done), `ready` and `live` (online booking open now)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GET/POST /api/v1/bookings/org/services`, `PATCH /services/{id}`                                                                    | `X-Barrels-Organisation`; read for members; POST needs `bookings.services.create`, PATCH `bookings.services.update` (owners and admins hold them; a member needs the role bundle of the same name, dashes for dots) Setting or changing a service's `deposit_minor` or `new_clients_only` also needs `bookings.payment_settings.update`; its price stays with the services keys.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Duration, buffers, price and deposit (minor units; deposit at most the price); deactivate with `active: false`. `price_varies` (default false; null on PATCH is 422) marks a starting price, shown as "From EC$X": display only, deposits still use `price_minor`. It appears on `BookingServicePublic`, the storefront's services, the home page's `featured_services`, and is copied onto each booking when it is made (`BookingPublicDetail`, `BookingStudioDetail`, `BookingAgendaItem`), so a later edit never changes an existing booking (#2054). `rebook_after_days` (1 to 365, null = off; null on PATCH switches it off; always null on an add-on) offers customers one email reminder to book again: the storefront's services carry it, `BookingPublicCreate.rebook_reminder` (default false, ignored when the service offers none) asks for it, `BookingPublicDetail.rebook_reminder_days` and `BookingStudioDetail.rebook_reminder` report it (#2054) `POST` and `PATCH` that set or change `deposit_minor` or `new_clients_only` also need a fresh "Confirm it's you" on the session (403 `recent_sign_in_required`, #3618).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GET/POST /api/v1/bookings/org/providers`, `PATCH /providers/{id}`                                                                  | `X-Barrels-Organisation`; read for members; POST needs `bookings.providers.create`, PATCH `bookings.providers.update` (same rule)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Providers and the services they perform; another organisation's service 404                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GET/PUT /api/v1/bookings/org/providers/{id}/hours`                                                                                 | `X-Barrels-Organisation`; read for members; PUT needs `bookings.hours.replace` (same rule)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Replace the weekly plan; overlapping periods on one day 422                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GET /api/v1/bookings/org/providers/{id}/offers`, `PUT` or `DELETE /api/v1/bookings/org/providers/{id}/services/{service_id}/offer` | Read: member or API key `bookings.read`. Write: a member holding `bookings.provider_offers.set` (PUT) or `bookings.provider_offers.clear` (DELETE); owners and admins hold them; no API key                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | A provider's own price and/or length for a service they offer (#2054; a senior and a junior stylist). `BookingProviderOfferUpdate`: `price_minor` (>= 0) and `duration_min` (5 to 720), each null for the service's own value; both null clears, as `DELETE` does. A service the provider does not offer is 404; another organisation's ids 404. Each row is `BookingProviderOffer`: the override (or null) and `effective_price_minor` / `effective_duration_min`, the values bookings use. The GET lists only services with an override. Changes are audited (`booking_provider` entity, actions `offer_set` and `offer_clear`). Editing a provider's service list keeps the offers of the services that stay. Bookings already made keep their price and length; a reschedule keeps both. Buffers and add-on prices stay on the service; a service's own deposit is capped at the offer price                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `GET /api/v1/bookings/org/settings`                                                                                                 | Member or API key `bookings.read`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Settings screen in one call: `waitlist_enabled` (the waitlist switch, #2054, off by default), profile (null before it exists, with the contact options), services, providers with `service_ids` and `working_hours`, `deposits_available` (false without the `payments` entitlement, where deposits are stored but not collected) and `card_payments_available` (Stripe test-mode card payments are on for the platform)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `PUT /api/v1/bookings/org/services/order`, `PUT /providers/order`                                                                   | Admin member or API key `bookings.write`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Body `{ids}`: each `sort_order` becomes its position; a foreign or unknown id 404, duplicates or an empty list 422                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET/POST /api/v1/bookings/org/providers/{id}/exceptions`, `DELETE /api/v1/bookings/org/exceptions/{exception_id}`                  | Read: member or API key `bookings.read`. POST needs `bookings.exceptions.create`, DELETE `bookings.exceptions.delete` (same rule; no API key)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Dated `time_off` and `extra_hours`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET /api/v1/bookings/org/calendar-feed`                                                                                            | A member holding `bookings.calendar.read` (owners and admins hold it; a member needs the role bundle of the same name with dots and underscores as dashes; no API key)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Whether the business has its private calendar feed, with `created_at` and `rotated_at`. The address is never returned here (only the SHA-256 of its token is stored)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `POST /api/v1/bookings/org/calendar-feed`                                                                                           | A member holding `bookings.calendar_feed.create` (owners and admins hold it; a member needs the role bundle of the same name with dots and underscores as dashes; no API key)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Creates the feed, one per business (409 when it exists). 201 returns `url` (the https address to subscribe to; webcal:// on iPhone), `created_at` and `rotated_at`: the only time the address is shown                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `POST /api/v1/bookings/org/calendar-feed/rotate`                                                                                    | A member holding `bookings.calendar_feed.rotate` (owners and admins hold it; a member needs the role bundle of the same name with dots and underscores as dashes; no API key)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Replaces the address and returns the new `url` once; the old address answers 404 at once (404 when no feed exists)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET /api/v1/bookings/org/external-calendars`                                                                                       | Member or API key `bookings.read`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Each provider's external ICS calendar (#1977): `url_masked` (the https host only, never the path or query), `enabled`, `stale_after_minutes`, `last_attempt_at`, `last_success_at`, `last_error` (short code: `unsafe_url`, `fetch_failed`, `not_calendar`), `recurring_skipped` (recurring series the last read could not expand in full: an unsupported rule or the feed's occurrence limit), `invalid_events` (events in the last read that could not be used and were skipped) and `stale` (for an enabled feed: true when the last success is outside the window or never happened; the last known busy time still blocks slots; disabled feeds are never stale and block nothing)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `POST /api/v1/bookings/org/external-calendars`                                                                                      | A member holding `bookings.external_calendars.create` (owners and admins hold it; a member needs the role bundle of the same name with dots and underscores as dashes; no API key)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Connects a provider's https ICS calendar (`provider_id`, `url`, `enabled`, `stale_after_minutes` 15-1440). The address is stored as given and never shown in full. 201 returns the masked feed. One per provider (409); a non-https or credentialed address is 422                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `PATCH /api/v1/bookings/org/external-calendars/{id}`                                                                                | A member holding `bookings.external_calendars.update` (owners and admins hold it; a member needs the role bundle of the same name with dots and underscores as dashes; no API key)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Turn the calendar on or off, or change its stale window. Another business's id 404                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `DELETE /api/v1/bookings/org/external-calendars/{id}`                                                                               | A member holding `bookings.external_calendars.delete` (owners and admins hold it; a member needs the role bundle of the same name with dots and underscores as dashes; no API key)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Remove the calendar and the busy time it imported (204)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `POST /api/v1/bookings/org/external-calendars/{id}/refresh`                                                                         | A member holding `bookings.external_calendars.refresh` (owners and admins hold it; a member needs the role bundle of the same name with dots and underscores as dashes; no API key)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Read the calendar now (outbound-guarded, no redirects, 2 MB cap). 409 when it was read in the last minute                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `GET /api/v1/bookings/public/calendar/{token}.ics`                                                                                  | Public: the token in the path is the only credential; 60 a minute (429); unknown, malformed, rotated, disabled or unentitled feeds 404                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `text/calendar` of the business's bookings from 7 days ago to the booking horizon: pending and accepted requests awaiting payment (TENTATIVE; a deposit awaited before acceptance is not listed), confirmed, completed and no-show as events; cancelled ones as CANCELLED for 14 days after cancellation. Each event: service name and the customer's first name only (no phone, e-mail, notes or manage link), provider in the description, profile city as location, stable UID `booking-<id>@barrels.gd`, `X-WR-CALNAME` the business name, `Cache-Control: private, max-age=300`. Rules in `apps/api/fastapi/src/bookings/calendar_feed.py`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `GET /api/v1/bookings/org/closures?page&size&ends_on_from`                                                                          | Member or API key `bookings.read`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Whole-business closures (BK-20): local days closed for every provider, both ends inclusive, earliest first. Optional `ends_on_from` (date) keeps only closures ending on or after that day, filtered in SQL                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `POST /api/v1/bookings/org/closures`                                                                                                | A member holding `bookings.closures.create` (owners and admins hold it; a member needs the role bundle of the same name with dots and underscores as dashes; no API key)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Close local days (at most 366, end not before start, reason up to 200 characters). Removes every provider's slots for those days; a customer's create into them answers the plain 409. The 201 body lists the active bookings inside the closure as `affected_bookings` (`id`, `starts_at`, `customer_first_name` only); none is cancelled                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `DELETE /api/v1/bookings/org/closures/{id}`                                                                                         | A member holding `bookings.closures.delete` (owners and admins hold it; a member needs the role bundle of the same name with dots and underscores as dashes; no API key)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Reopen by removing one closure; deleting one already gone answers 204 again; another business's closure 404                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GET /api/v1/bookings/org/bookings?starts_from&ends_before`                                                                         | `X-Barrels-Organisation`, any member                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Bookings overlapping the range, earliest first, as a flat list (not grouped by day, not paged). Each item is the same `BookingAgendaItem` `GET /org/agenda` returns and is built by the same code (`studio.agenda_items`), so both carry `payment_kind`, `deposit_to_business_minor`, `hold_expires_at`, `hold_expires_soon`, `deposit_captured_minor` and `deposit_refunded_minor`. The range may span at most 62 days, the agenda's cap (`MAX_AGENDA_DAYS`); wider is a 422, because every booking id in the window is bound into the batched lookups (#2045)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `GET /api/v1/bookings/public/{slug}`                                                                                                | None (60/minute)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Storefront: `waitlist_enabled` (true while the business takes waitlist requests; the booking page offers the join form on a fully booked day only then, #2054), active services (each with `price_minor`, the lowest price across the providers, and `price_max_minor` when they differ; `duration_min` and `duration_max_min` likewise, with `duration_varies` true when the lengths differ and the storefront shows "From <length>" (#2054); `due_at_booking_minor`: the deposit, the full price, or 0; above 0 the emailed-code step comes first) and providers, `add_ons` (`BookingPublicAddOn`: `id`, `name`, `description`, `duration_min`, `price_minor`, `service_ids`; empty unless the business switched add-ons on, `add_ons_enabled`), and `contact` (`BookingBusinessContact`: `phone`, `whatsapp`, `instagram`, `email`, each null when unset); `brand_color` (`#rrggbb` or null) and `logo_url` (the https public address of the business logo, null unless it is still a complete `booking-logo` upload of this business), `cover_url` (the same rule for the `booking-cover` photo) and `business_type` (or null); unknown or disabled 404, except that an address the business released less than 90 days ago (#3619) answers with the business's current page, whose `slug` is the new address (clients redirect); every other public route keeps the 404 for it, and another business cannot take it (409) until the hold ends. The manage detail (`/bookings/public/bookings/{token}`) and the create receipt's `booking` carry the same `contact` for the booking's own business, plus `payment` (`BookingPaymentSummary`, null when nothing was due at booking: `status` `due`/`paid`/`refunded`/`unpaid`, `amount_minor`, `payment_kind` (`deposit`, or `payment` when the amount is the full price; clients say "Pay your deposit" or "Pay now"), `paid_minor`, `refunded_minor`, `currency`, and `checkout_url` only while an online payment is due), and `hold_ends_at` (while `pending_payment`: when the unpaid hold is released), and `deposit_non_refundable` and `booking_policy` (plain text, or null). The storefront carries the same two fields. The storefront also carries `about` (the business's plain text, or null; render it as text with its line breaks, never as HTML) and `gallery` (`BookingGalleryImage`: `id` and the https `url` of each photograph, at most 12, in the business's own order; empty when it has none or while it is paused). Stripe Checkout returns the customer to `<BOOKINGS_APP_URL>/checkout/return?booking=<id>&result=paid\|cancelled`; `deposit_collection`, `deposit_instructions`, `late_fee` (`{amount_minor, grace_min}` or null) and, per service, `deposit_to_business_minor` (the planned amount in `business` mode, else 0). `BookingPublicDetail` and `BookingStudioDetail` add `deposit_to_business_minor`; the public detail also `deposit_instructions` (only while that is above 0) and `late_fee`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `POST /api/v1/bookings/public/rebook-reminders/{token}/stop`                                                                        | None (20/minute, the manage cancel scope)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Switches off reminders to book again for the booking's customer at that business (#2075); 204, idempotent. `token` is the stop link minted for the reminder mail (signed, purpose `rebook-stop`, valid 30 days past the latest send time; it opens no manage route) or the booking's manage token. Also the mail's one-click `List-Unsubscribe` target (RFC 8058), so any body is accepted. Unknown, expired or tampered tokens 404. The bookings app page `/reminders/stop/<token>` shows a button; opening it changes nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `POST /api/v1/bookings/public/{slug}/waitlist/email-code` · `POST …/waitlist/email-code/confirm`                                    | None (Turnstile always; 5 codes a minute and 20 an hour per visitor, the code limit per address too; 429)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Proof for joining the waitlist (#2054, gap 8). The request emails a 6-digit code bound to this address, service and local date and answers `BookingWaitlistCodeSent` (`required`, `expires_in_seconds`); `required` is false only for a signed-in account whose verified email matches (no code). The answer does not depend on whether the address is a customer. Confirm answers `BookingWaitlistProof`: the single-use `proof` (sent as `email_proof` in the join) and `expires_in_seconds` (900). A switched-off business answers 409 `WAITLIST_CLOSED`; an unknown slug 404; a date outside today to the booking horizon 422                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `POST /api/v1/bookings/public/{slug}/waitlist`                                                                                      | None (Turnstile always; 10/minute, 429). `email_proof` is needed (403 `email_verification_required` otherwise) unless the caller is signed in with a verified email that matches `customer_email` and Turnstile answers; when Turnstile is unreachable the account exemption is off and the proof is required                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Join the waitlist for one service on one local date (`wanted_on`), optionally `provider_id` and `window` (`any`, `morning`, `afternoon`, `evening`). Name and email required, phone optional. 201 with the same shape whether or not the address is a customer; a repeat for the same service and date returns the entry held. 409 `WAITLIST_CLOSED` while the business has the switch off, `WAITLIST_FULL` at three active entries per person (a separate limit from the code limits), `WAITLIST_DAY_CLOSED` for a day with no working hours for the service (or a whole-business closure; the email-code request answers the same 409, #2209). Dates outside today to the booking horizon 422. A filled honeypot `website` gets 201 and stores nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `POST /api/v1/bookings/public/waitlist/{token}/leave`                                                                               | None (60/minute, its own scope)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Closes the entry the leave link in a waitlist mail belongs to. Signed for the entry and purpose `waitlist-leave`, valid until its date ends; also the one-click `List-Unsubscribe` target (any body). 204, idempotent; unknown, expired or tampered links 404                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `GET /api/v1/bookings/org/waitlist?service_id&wanted_on&limit&offset`                                                               | Member with `bookings.agenda.read` (session; no API key)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | The entries for one service and local date in join order: status, customer name, email and phone, window, provider, `notify_count` (at most 3), `notified_at`, `expires_at`, `closed_at`, plus `enabled`. Another organisation sees none                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `DELETE /api/v1/bookings/org/waitlist/{entry_id}`                                                                                   | Member with `bookings.bookings.manage` (session)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Staff remove an entry (status `removed`); 204; another organisation's entry 404                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `PUT /api/v1/bookings/org/waitlist/settings`                                                                                        | Member with `bookings.settings.manage` (session)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Switch the waitlist on or off (`enabled`, default off); returns `enabled`. Off stops joins and new mails; held entries resume if switched back on before their date ends                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `GET /api/v1/bookings/public/businesses?q&category&type&page`                                                                       | None (60/minute, 429)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Barrels Bookings home page (ADR-0024; owner decision 22 Nov 2026). Only businesses that opted in (`listed`, off by default) and are open for booking: enabled, entitled to `bookings`, in an active organisation, with an active service. 24 to a page, `page` 1 to 1000 (other values 422); `q` (up to 80 characters) matches name, category, short description or city, case-insensitively with `%`, `_` and `\` literal; `category` is an exact match ignoring case; `type` keeps one business type (the fixed list above, 422 for anything else). Response: `items` (`BookingPublicBusiness`: `slug`, `name`, `category`, `short_description`, `city`, `brand_color`, `logo_url` (a complete booking-logo upload only, https), `cover_url` (a complete booking-cover upload only, https) and `business_type` (or null)), `page`, `has_more`, `categories` (distinct categories of every listed business, for the filter chips, not narrowed by `q`), and `types_available` (the distinct business types of the listed businesses, in the fixed list's order; the same visibility rules, not narrowed by `q`, `category` or `type`). Never returns contact details, notification or contact emails, owner data, the organisation id or the manage URL template. Enabled through the `listed` switch on `PUT /bookings/org/profile`; `businesses` is a reserved slug (422) because the listing takes that path word Each card also carries `featured_services` (`BookingFeaturedService`: `id`, `name`, `price_minor`, `price_varies`, `currency`, `duration_min`, `duration_varies`; the lowest price and length across the providers, with the "From" flags): up to three active services that are not add-ons, in the booking page's order (sort order, then name), loaded in one query for the page; empty when none.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GET /api/v1/bookings/public/businesses/sign-up`                                                                                    | None (60/minute, 429)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Whether a business can sign itself up now (`BookingBusinessSignupStatus`): `enabled` follows the `bookings-self-signup` flag, or `BOOKINGS_SELF_SIGNUP_ENABLED` while the flag has no row (so `POST /bookings/me/organisations` answers), and `trial_days` is the free trial's length (30). The home page and the Studio offer "Start your business" only while it is on; otherwise they say Barrels staff set businesses up (#2048)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `GET/POST /api/v1/bookings/org/gallery`, `PUT /api/v1/bookings/org/gallery/order`, `DELETE /api/v1/bookings/org/gallery/{photo_id}` | `X-Barrels-Organisation`; read for members; POST needs `bookings.gallery.add`, PUT order `bookings.gallery.reorder`, DELETE `bookings.gallery.remove` (same rule)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | The business's photographs of its work, in the order it arranged (`BookingGalleryPhotoPublic`: `id`, `file_id`, `sort_order`, `created_at`). POST takes `file_id`, a completed `booking-gallery` upload of this business (5 MB, 8 megapixels, metadata stripped), and appends it: not a finished upload of this business, or a thirteenth photograph, is 409; a file already in the gallery answers the row that is there. The order route takes `ids` and sets each `sort_order` to its position (another business's id 404). DELETE answers 204 and renumbers what is left, so the order never has a hole. The file is deleted within 25 hours by the hourly `sweep_booking_uploads` job (`src/storage/sweep.py`), once no reference is left; its address stops opening within about an hour (#2014). Public on the storefront as `gallery`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `GET /api/v1/bookings/public/{slug}/availability?service_id&first_day&last_day[&provider_id&add_on_ids]`                            | None (60/minute)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Open slots (UTC) with free provider ids; at most 14 local days. Each provider's slot length is their own offer (#2054): `BookingSlot.offers` lists each provider who can take the slot with `ends_at` (add-ons included), `price_minor` and `duration_min` (the provider's main service, before add-ons); `ends_at` is the earliest of them. Pick a provider to book at their price; an any-provider booking is charged the price of the provider it lands with, and `due_at_booking_minor` quotes the highest offer so the emailed-code step is never under-asked. `add_on_ids` (up to 5) lengthen the slot by the add-ons' minutes and are refused (422) while the business has add-ons off. `due_at_booking_minor` is what booking with those add-ons charges now (0 = nothing), priced by the same path as create; `email_code_required` is true when an anonymous visitor must pass the emailed-code step (a signed-in verified booker may skip it)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

| `GET /api/v1/bookings/org/agenda?from_date&to_date[&provider_id&status&limit&offset]` | Member or API key `bookings.read` | Bookings grouped by local day; at most 62 days (422), paged with `limit` and `offset`. Each item has `reference` (29 Nov 2026, #1952: the short reference unique within the business, prefix plus a number from 1001; null only for a booking the previous release made during a rolling deploy) and `expires_at`: for a `pending` request, when it cancels itself if not confirmed (the earlier of `pending_expiry_hours` after it was made and its start, the expiry job's own rule); null otherwise; `hold_expires_at` (a `pending_payment` booking: when its unpaid deposit hold releases) and `hold_expires_soon` (true within two hours of it), and `deposit_to_business_minor` (a business-collected deposit still unpaid; due only while `status` is `pending` or `confirmed`), and `deposit_captured_minor` and `deposit_refunded_minor` (28 Nov 2026, #1939): what was taken online for the deposit and what has gone back, the same meaning as on the booking detail, 0 when there is no online deposit. A `cancelled` booking with captured money and nothing refunded still holds the customer's money. Read in one batched lookup for the page's bookings that have a deposit, not one query each |
| `GET /api/v1/bookings/org/bookings/search?reference` | Same as the agenda | Finds a booking by its short reference (1 to 20 characters, matched case-insensitively, exact match only) within the caller's business; answers a list of agenda items (at most one). Another business's reference answers an empty list, never a 404, so the route does not confirm a reference exists elsewhere. The reference is not a credential: no public route accepts it, and the guest manage link still needs its own token |
| `GET /api/v1/bookings/org/bookings/{id}` | Same | Studio view (with `reference`, as on the agenda; staff-created bookings from `POST /org/bookings` and Acuity imports get one too) with customer contact details (`customer.gets_mail` false: no address to write to; a set `email` is then an earlier one, to show only; contacts carry the same field), history and deposit state (`payment_kind`: `deposit` or `payment`, the latter when the booking asked for the full price; the agenda items carry it too; history notes follow it: "Payment paid", "Payment refunded"; each history row has a `reason` from a fixed list, or null; `deposit_route`, read-only: `wipay`, `stripe_test`, `payment_link` or `none`, the rail `deposit_payments.deposit_route` gives for the booking's currency and business right now, so Studio can offer "Mark deposit received" for a payment-link deposit); `deposit_provider` (the deposit's payment provider, `wipay`, `stripe`, `manual`, or null) lets Studio offer "Record a WiPay refund" only for a WiPay deposit (#1671); another organisation's id 404 |
| `GET /api/v1/bookings/org/customers[?q&limit&offset&retention]` | Signed-in member only (`BookingsOrgMember`), never an API key (decision 26 Nov 2026: a leaked `bookings.read` key must not pull every customer's email and phone); 30/minute (429) | `BookingCustomerList` (`total`, `limit`, `offset`, `customers`, `retention`): `retention=true` (ADR-0075, #3996) fills `retention` with `total` and `counts` (`new`, `current`, `at_risk`, `dormant`, `resurrected`) per customer, from kept past bookings, counts only, computed in SQL; it covers the whole organisation and ignores `q`, `limit` and `offset`; otherwise it is null. One row per customer of the organisation with at least one booking that was not cancelled. Each row has `id`, `name`, `email`, `phone` (from the contact, ADR-0028; the phone as typed), `bookings_count` (cancelled bookings left out), `last_visit_at` (latest past `confirmed` or `completed` booking), `next_booking_at` (next `pending_payment`, `pending` or `confirmed` booking) and `returning` (more than one counted booking). `q` (at most 100 characters) matches name, email or phone in any case, and a phone on its digits alone. Whoever has a booking coming up is first (soonest first), then the most recent visit. `limit` 1 to 200 (default 50). A search of three or more digits (no letter or `@`) also matches phone numbers on their digits alone. An erased contact is left out. Every join repeats `organisation_id`. Read only; tests `tests/bookings/test_studio_customers.py`, `tests/bookings/test_retention_state.py` |
| `GET/PUT /api/v1/bookings/org/customers/{customer_id}/notes` | Signed-in member only, never an API key; GET needs `bookings.notes.read`, PUT `bookings.notes.write` (every member holds both through the default `bookings-member` grant, written on joining and by migration `bookingsmembergrants20261211`; an admin can revoke it per member, then 403); GET 60/minute, PUT 30/minute (429) | The business's private notes about one customer (#2054): colour formula, allergies, preferences (`BookingCustomerNotes`: `customer_id`, `staff_notes` plain text or null, `updated_at`, `updated_by_name`: who last saved them, null for a merge or a deleted or unnamed account). PUT `{staff_notes}` replaces them: plain text up to 2000 characters after line endings become `\n` and control characters are dropped; blank clears them (and `updated_at`). Another business's customer, or an unknown id, is 404. Never on a public page, a booking read (`BookingStudioDetail` also answers API keys) or an email. Erasing the contact clears them, and an erased customer takes no new notes (PUT 409). Merging two contacts appends the dropped customer's notes to the kept one's, separated by a blank line; the merged text can run past 2000 characters and must be shortened before it can be saved again. The text is never logged. Tests `tests/bookings/test_customer_notes.py` |
| `GET /api/v1/bookings/org/customers/{customer_id}/notes/history` | Same as the notes read (`bookings.notes.read`); 60/minute (429) | Every saved version of the notes, newest first, at most 50 (`BookingCustomerNoteHistory`: `customer_id`, `versions` of `BookingCustomerNoteVersion`: `staff_notes` as saved or null when cleared, `source` `edit` or `merge`, `changed_by_name`, `changed_at`). Each PUT adds a version (owner decision 28 Nov 2026: full history); a merge adds a `merge` version and moves the dropped customer's versions to the kept one. Erasing the contact deletes every version. Table `bookings.customer_note_version` (migration `bookingnoteversions20261129`) |
| `POST /api/v1/bookings/org/bookings` | A member holding `bookings.bookings.create` (owners and admins do) or API key `bookings.write`; `Idempotency-Key` required | Staff entry (phone, walk-in, re-entered appointment): `confirmed`, source `studio`, no deposit; ignores lead time, horizon and weekly hours, but an overlap is 409; provider must offer the service (422); optional customer email, emailed only with `send_confirmation` |
| `POST /api/v1/bookings/org/bookings/{id}/confirm`, `/decline`, `/cancel`, `/no-show`, `/complete` | A member holding the action's own key (`bookings.bookings.confirm`, `.decline`, `.cancel`, `.no_show`, `.complete`; owners and admins hold all) or API key `bookings.write` | Studio actions through the status machine; decline and cancel need a `reason`, take an optional `reason_code` (`customer_request`, `business_closed`, `staff_unavailable`, `weather`, `other`) kept on the history row, email the customer and emit `booking.cancelled`; an illegal move 409. Confirm accepts a `pending` request: a request paid by card after acceptance (`pay_after_acceptance`, deposit not yet paid) moves to `pending_payment`, its payment hold starts then (`accepted_at`; 24 hours unless the business set `deposit_hold_minutes`, never under 30 minutes) and paying confirms it. A card checkout ends when the hold does (Stripe `expires_at`). A checkout ends at least 31 minutes after acceptance (Stripe's minimum is 30), or at the hold when that is longer, and never after 24 hours. Accepting less than 30 minutes before the start is 409 "Too close to the start" (cancel the request, or the customer books a later time). If online payment is off by then (the `payments` entitlement or the deposit collection changed), the request is confirmed with no card payment: the deposit becomes one paid to the business (`deposit_to_business_minor`, `deposit_minor` 0, `pay_after_acceptance` false), the response sets `accepted_without_payment: true`, and the booking follows the direct-payment path (Mark deposit received). If the payment cannot start (a Stripe failure is never replaced by a manual payment at acceptance), the answer is 409 "The payment could not be started" and the request stays `pending` (nothing is kept, so Confirm can be retried); every other request becomes `confirmed` |
| `POST /api/v1/bookings/org/bookings/{id}/reschedule` | A member holding `bookings.bookings.reschedule` (owners and admins do) or API key `bookings.write` | Staff move a `pending` or `confirmed` booking to a new `starts_at` (same provider and service): ignores hours, lead time and horizon like staff entry, but the time must be in the future and on a whole minute (422) and an overlap is 409; any other status 409; the same time is a no-op; the customer is emailed (no manage link) and `booking.rescheduled` is emitted |
| `POST /api/v1/bookings/org/bookings/{id}/manual-deposit` | Owner or admin member only (no API key), organisation must hold `bookings` and `payments`; `Idempotency-Key` required | Records a deposit taken outside Stripe (`method` cash/bank_transfer/cheque/payment_link, optional `reference`; `payment_link` is a card payment made on the business's own payment link) through the payments manual rail, so `deposit_captured_minor` shows it and a `pending_payment` booking is confirmed; writes an audit entry and a history note with the actor; no deposit, closed booking, deposit already paid, an online payment in flight, or a failed or expired card payment is 409 |
| `POST /api/v1/bookings/org/bookings/{id}/deposit-received`, `DELETE …/deposit-received` | Session only: owner, admin, or a member granted `bookings.deposits.manage` (no API key); `X-Barrels-Organisation` | Marks (POST: `method` cash, bank_transfer, paypal or other, optional `reference` up to 100, optional `received_at`, default now, 422 when in the future) or undoes (DELETE) a deposit paid to the business by hand (`deposit_to_business_minor`), with no ledger entry. Only a pending, confirmed or completed booking with such a deposit (cancelled, declined and no-show are refused); 409 with `code` (`NO_BUSINESS_DEPOSIT`, `BOOKING_NOT_OPEN`, `DEPOSIT_ALREADY_RECEIVED`, `DEPOSIT_NOT_RECEIVED`). Audited; a staff-only history note that sends no calendar update. For a customer whose contact is erased the reference is not kept, and the note says so. Answers `BookingStudioDetail` (history rows carry `reason`) |

Customer reschedule (`/bookings/public/bookings/{token}/reschedule`) answers 409 "Pay first, then you can change the time" while a request the business accepted is `pending_payment`; cancelling stays open. For these requests the unpaid hold runs from `accepted_at` (`hold_ends_at` on the manage page, `hold_expires_at` in the studio agenda); the calendar feed shows them as TENTATIVE, not confirmed.

Overlapping active bookings for one provider are refused by the database
(`booking_no_overlap`).

Add-ons (owner decision 23 Nov 2026; `profile.add_ons_enabled`, off by default): a
service with `is_add_on: true` (and optional `add_on_categories`, which restrict it
to main services in those categories) is never bookable alone. The public create
body takes `add_on_ids` (up to 5; the server checks each is an active add-on of the
business and offered with the main service, else 422, and reads its price and length
itself). The booking's `price_minor`, `deposit_minor` and `starts_at`..`ends_at` cover
the main service plus add-ons; the deposit rule applies to the combined price, and a
main service's own deposit wins (add-on deposits are ignored). `BookingPublicDetail`
and the studio detail carry `add_ons` (name, duration, price as booked); the agenda
items carry `add_on_names`. A main service can also be offered as an add-on (`also_add_on: true`, #1862): it stays bookable alone, is listed in `add_ons` too (never with itself) and can be sent in `add_on_ids` for main services in its `add_on_categories` (empty means any); `is_add_on` still means add-on only and clears `also_add_on`. Reschedules keep the add-ons. Mails and the ICS list them.

New-client services (#1863): a service with `new_clients_only` is never refused, so no answer reveals a customer's history. Every public booking of it is a `pending` request staff confirm, even when the business auto-confirms (a deposit still starts `pending_payment`); the response and the "request received" mail are the same for everyone. When the customer is a returning client (their contact in that business, or one linked to the same account, has a confirmed or completed booking) the booking is flagged for staff: `returning_client` on `BookingStudioDetail` and `BookingAgendaItem`, plus a history note. The flag is never on a public payload or mail. Staff bookings are confirmed and unflagged. `new_clients_only` cannot be combined with `is_add_on` or `also_add_on` (422), and an explicit `null` for `active`, `is_add_on`, `also_add_on` or `new_clients_only` is 422 (leave it out to keep it). `first_visit_lead_days` (0 to 60) and `first_visit_categories` are kept only with `new_clients_only`, shown on the storefront service and `BookingPublicDetail`, and not enforced.
`BookingPublicDetail.business_name` is the business's display name, the same one
the storefront shows as `display_name`, so the manage page can name who to contact.

Booking hygiene (issue #1808): the profile's `pending_expiry_hours` (1 to 168, default 24;
null expires a request only at its start time) and `max_open_per_customer` (1 to 20,
default 3) are optional with stored-value semantics, so a PUT that leaves them out keeps
them. A booking request the business does not confirm in time is cancelled by the
worker job `expire_pending_bookings` (every 5 minutes; a request whose start has passed
always expires). The slot is released and the customer gets a short email with a link
to book again (no business email needed); pending payments are not touched. The public
create answers 409 with the generic text "We can't take another online booking for this
email right now. Please contact the business to book." (the same whatever the count, so
it does not reveal that bookings exist for an address) when the same customer (addresses
compare case-insensitively) already holds `max_open_per_customer` future pending,
pending-payment or confirmed bookings; staff and walk-in entries are not refused. The cap
limits careless repeat bookings. It is not abuse protection: plus-addressing
(`name+tag@...`) gives a fresh customer, and someone who uses another person's email can
hold slots until those requests expire. The rate limit and Turnstile remain the abuse
controls. Confirmed bookings that
ended more than 48 hours ago become `completed` through the hourly job
`complete_finished_bookings`, recorded as the system's own move: no reward, email or
webhook (a completion the business marks by hand still earns rewards).

Paused businesses (ADR-0066 slice 4a, switch `BOOKINGS_ACCESS_FOLLOWS_SUBSCRIPTION`, off by
default): `bookings.profile.paused_at` is set by the daily job `evaluate_paused_businesses`
and the app-subscription webhook for a `trial` or `subscription` grant with no trial, no
active or past-due subscription and the 7-day grace used up; `manual` grants never pause. While
paused, `GET /bookings/public/{slug}` answers 200 with `accepting_bookings: false`, the
`contact` and no services; `availability`, `email-code` and public `bookings` answer 409
"This business is not taking online bookings right now" with `code: BUSINESS_PAUSED`; manage,
cancel, reschedule and `.ics` by token, reminders and the calendar feed are unchanged; the
home listing hides it. `GET /bookings/me/organisations` and the profile and settings reads
carry `paused_at`. Studio writes are not refused yet (slice 4b).

Deposits: when a service has a deposit (its own, or the business `deposit_mode` rule
when the service has none) and the organisation holds the `payments`
entitlement, `POST /bookings/public/{slug}/bookings` answers a booking in
`pending_payment` (a deposit booking only; the slot is held meanwhile) with `payment_required: true` and a `checkout_url` (21 Nov 2026: the
business's WiPay checkout when its account is ready; else the Stripe test checkout when
configured; else the business's own `deposit_payment_link` (profile field, https only; a new or changed link must be on the provider allowlist `PAYMENTS_PAYMENT_LINK_HOSTS`, an exact host or a subdomain of one; a stored link that fails the check is never offered: the route falls to none, and the summaries and mail carry no link);
else no online deposit, so the booking is made with `deposit_minor` 0 and paid in the
salon). Staff confirm a payment-link deposit with `manual-deposit`. Unpaid bookings are
cancelled and their slot released after the business's `deposit_hold_minutes` (profile field;
null means 30). A hosted online checkout (WiPay or the Stripe test checkout) is held at most the online cap
whatever is stored (120 minutes for a booking made online; 23 hours for a request the business
accepts; see the profile row above), so its hold can be shorter than the stored value.
A payment link or a salon-paid booking keeps the stored value. The business-wide
deposit rule (`deposit_mode`, `deposit_percent`, `deposit_fixed_minor` on the profile) applies
when a service has no deposit of its own and a payment route exists. `BookingPaymentSummary`
and the studio detail carry `balance_at_salon_minor` (the price less the deposit); the customer
mails show "Deposit paid XCD x, remaining XCD y at the salon." once a deposit is paid. Receipt
fields and the profile fields are additive.

Email code before a deposit (#471, ADR-0018): a deposit booking needs `email_proof` in
the create body unless the caller is a signed-in account (any session, including the
bookings app's) whose verified or administrator-activated email equals
`customer_email`. Without it the create answers 403 `email_verification_required` and
stores nothing. `POST /bookings/public/{slug}/email-code` (`service_id`, `starts_at`,
`customer_email`, optional `add_on_ids` so the combined price is checked, Turnstile; 5/minute and 20/hour per visitor, 5 per email per hour)
emails a 6-digit code (10 minutes) and answers `{required, expires_in_seconds}`
(`required: false` and no mail when no step applies). `POST
/bookings/public/{slug}/email-code/confirm` (same fields plus `code`) answers `{proof,
expires_in_seconds}`: wrong or expired 400, five wrong answers lock the email for 15
minutes (429), Redis down 503. The proof is single use, valid 15 minutes and bound to
organisation, email, service and start time. Both routes and `email_proof` are additive.

## Billing

The first billing vertical slice uses Stripe-hosted Checkout for one configured
recurring Price. It proves subscription Checkout and signed webhook delivery; it
does not persist customers/subscriptions or provision paid access yet.

| Endpoint                                 | Authentication        | Contract                                                                                                                                                                                                                                                                       |
| ---------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /api/v1/billing/checkout-sessions` | Bearer token required | Creates a Stripe Checkout Session in `subscription` mode and returns `{"id":"cs_...","url":"https://checkout.stripe.com/..."}`. Test-only legacy route: 503 while `BILLING_STRIPE_LIVE_ENABLED` is on (ADR-0065); plan billing uses `POST /billing/org/subscriptions/checkout` |

The Checkout Session associates the authenticated user with Stripe using
`client_reference_id` plus `user_id` metadata on both the Session and resulting
Subscription. Stripe API failures return 502. Missing billing configuration returns
503, and so does a key that does not match the billing mode (see the live switch in
`docs/env.md`; the owner steps are in ADR-0065 "Going live").

Local Stripe test-mode flow:

1. In the Stripe test Dashboard, create a recurring Price (the product brief's test
   target is XCD 5/month) and set its `price_...` ID as
   `BILLING_STRIPE_PRICE_ID`.
2. Set `BILLING_STRIPE_SECRET_KEY` to the test `sk_test_...` key.
3. Forward Stripe events to the local API:

   ```bash
   stripe listen \
     --events checkout.session.completed,customer.subscription.created,customer.subscription.updated,customer.subscription.deleted,invoice.paid,invoice.payment_failed \
     --forward-to localhost:8000/api/v1/billing/webhooks/stripe
   ```

4. Set `BILLING_STRIPE_WEBHOOK_SECRET` to the `whsec_...` value printed by the
   listener, restart FastAPI, authenticate in Scalar, and call the Checkout endpoint.
5. Open the returned URL and use Stripe's interactive test card
   `4242 4242 4242 4242`, any future expiry, and any three-digit CVC.

### Barrels invoicing (P1-P3)

Barrels invoices its own service-line clients; a customer is a platform
organisation. Every route below needs a superuser or the `billing.manage`
permission (403 otherwise). Money is integer minor units (XCD cents). Totals and
tax are computed on the server (`Decimal`, half-up per line); clients never send
or trust a total.

| Endpoint                                                                                  | Contract                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET/POST /api/v1/billing/customers`, `GET/PATCH /api/v1/billing/customers/{customer_id}` | One customer per organisation (409 if already a customer, 404 for an unknown organisation)                                                                                                                                                                                                                                                                                                |
| `GET /api/v1/billing/invoices`                                                            | Paginated, newest first; filters `status`, `customer_id`, `q` (number or customer name), `overdue`                                                                                                                                                                                                                                                                                        |
| `POST /api/v1/billing/invoices`                                                           | Create a draft with lines (`description`, `quantity` up to 3 dp, `unit_price_minor`, optional `tax_rate` percent up to 2 dp, default from `BILLING_INVOICE_DEFAULT_TAX_RATE`)                                                                                                                                                                                                             |
| `GET/PUT/DELETE /api/v1/billing/invoices/{invoice_id}`                                    | Read; replace a draft; delete a draft (409 once issued)                                                                                                                                                                                                                                                                                                                                   |
| `POST /api/v1/billing/invoices/{invoice_id}/issue`                                        | Draft only. Assigns the gapless `<prefix>-YYYY-NNNN` number, issue date (optional body) and due date (net 30), stores the PDF privately when storage is configured and queues the customer email                                                                                                                                                                                          |
| `POST /api/v1/billing/invoices/{invoice_id}/void`                                         | Issued and unpaid only; `reason` required and audited                                                                                                                                                                                                                                                                                                                                     |
| `POST /api/v1/billing/invoices/{invoice_id}/payments`                                     | Manual `bank_transfer`, `cash` or `cheque`; 422 when above the outstanding balance or dated in the future; 409 on a non-open invoice. `Idempotency-Key` required (400 without; keyed per the invoice's organisation): the same key and body replays the first answer with `Idempotency-Replayed: true`, so a retry never records the payment twice; the same key with another body is 409 |
| `GET /api/v1/billing/invoices/{invoice_id}/pdf`                                           | `application/pdf`, rendered on demand                                                                                                                                                                                                                                                                                                                                                     |
| `GET /api/v1/billing/receivables`                                                         | Open invoices with ageing buckets `current`, `days_1_30`, `days_31_60`, `days_61_90`, `over_90` and a paginated list                                                                                                                                                                                                                                                                      |

Status machine: `draft -> issued -> partially_paid -> paid`, and `issued -> void`.
Reminder emails (7 days before due, on the due date, 7 days overdue) are sent by
the worker once per invoice and stage. The legal entity name, VAT rate and number
format are provisional settings (`docs/env.md`).

### Bookings price list (#2898)

`GET /api/v1/billing/public/plans/bookings` (`billingGetBookingsPricing`, public, 60 a
minute per address) is the one source of the Bookings price, in XCD minor units:
`base_monthly_minor` (2000), `extra_login_monthly_minor` (1000, for every staff login
beyond the first, front-desk logins included), `premium_monthly_minor` (3000, flat),
`premium_messages_included` (200 a month) and `premium_features` (new features only: `text_whatsapp_reminders`, `full_branding`, `locations`, `marketing`) and `premium_features_available` (the built subset, empty until a Premium feature ships; the plan page words the rest as coming soon). Cacheable (`Cache-Control` public, 5 minutes in the browser, an hour at the edge). With
`staff_logins` (1 to 100, else 422) and optionally `premium` (422 without `staff_logins`), `quote` holds the worked
monthly total; otherwise it is null. Clients render these values and never hard-code a
price. Premium features and keys may be added (additive).

### Barrels app subscriptions (ADR-0065)

Barrels sells its own app plans (first plan: `bookings-monthly`; its `plan_price` row moves to XCD 20.00 a month when `bookingsplanprice20261212` deploys, matching the price list in `src/billing/bookings_pricing.py`; running subscriptions keep their Stripe price until the owner moves them, #2898)
through Stripe Billing. Live money is intended for Bookings (ADR-0065, 11 Dec 2026
amendment): `BILLING_STRIPE_LIVE_ENABLED=false` (default, and staging) accepts only test keys
and refuses a live key with 503 before any request is sent; `true` accepts only live keys. Access is gated by the organisation role alone: an
organisation admin or owner passes whether or not they are a superuser, and no
global permission key applies. A member gets 403, and an organisation the caller
does not belong to gets 404 (a superuser outside the organisation gets 404 too).
Both routes accept an account token or the bookings studio session (`app` claim
`bookings`, ADR-0065 amendment, 23 Nov 2026); any other app's token gets 401. They
need no entitlement, because buying the app is how it becomes entitled. No
entitlement changes: app access is still set by the organisation routes.
Checkout returns the customer to `<BOOKINGS_APP_URL>/studio/<organisation slug>/plan`
(`?checkout=success` or `?checkout=cancelled`); the client cannot set the URL. A
free trial applies only where the organisation has a grant (Babydoll's first 30
days), once per organisation and plan.

| Endpoint                                          | Operation id                           | Contract                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/v1/billing/org/subscriptions`           | `billingListAppSubscriptions`          | `{"data": [...]}`, newest first. Each item: `id`, `app_key`, `plan_key`, `channel` (`stripe`), `status` (`incomplete`, `active`, `past_due`, `canceled`, `unpaid`), `currency`, `amount_minor`, `current_period_end`, `cancel_at_period_end`, `trial_end`, `premium` (the subscription carries the Premium add-on, #2898), `bought_logins` (staff logins paid for, null when not recorded, #3460), `created_at`. Also `purchasable`: the `plan_key:currency` keys a checkout can start for now (Stripe key and price configured); empty while billing is not set up                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `POST /api/v1/billing/org/subscriptions/checkout` | `billingCreateAppSubscriptionCheckout` | Body `{"plan_key": "bookings-monthly", "currency": "XCD", "staff_logins": 1, "premium": false}` (`staff_logins` 1 to 100 and `premium` are Bookings only, #2898: Stripe is sent the base price at quantity 1, the per-login price at quantity `staff_logins - 1` (left out at 0) and the Premium price at quantity 1; another plan with anything but the defaults is 422; a requested item whose Stripe price id is not configured is 503 before Stripe is called; a repeat call whose options differ from the open session's expires that session and returns a new `id` and `url`). 201 with `{"id": "<subscription id>", "url": "https://checkout.stripe.com/..."}`. A repeat call while the pending Checkout is still open returns the same `id` and `url` (201, no second Stripe session). Once that Checkout has expired, the pending row is canceled and a new one is created (new `id`). 404 unknown plan, 409 the app already has a live subscription, or the first Checkout is paid and Stripe has not reported it yet, 422 no price in that currency, 503 no Stripe price configured, or a Stripe key that does not match `BILLING_STRIPE_LIVE_ENABLED` |

The Checkout Session carries `client_reference_id` and metadata
(`organisation_id`, `app_subscription_id`, `plan_key`, `app_key`) on the Session and
the Subscription. The webhook `POST /api/v1/billing/webhooks/stripe` (hidden from
OpenAPI) applies `checkout.session.completed`, `checkout.session.expired`,
`customer.subscription.created|updated|deleted` and `invoice.payment_failed`
once per event id. An event strictly older than the last applied event is ignored;
a same-second event is applied in delivery order (the transition table refuses a
backward move). An event whose mode does not match `BILLING_STRIPE_LIVE_ENABLED` is refused with 503
and not recorded: while the switch is off, `livemode: true` events are refused; while
it is on, only `livemode: true` events are accepted. An event that names one of our rows that is not written yet
is answered 503 and not recorded for up to two hours after Stripe created it, so Stripe
sends it again. A canceled subscription stays canceled.

## Change history and notifications (platform core)

Shared services (ADR-0009) that any module can use; HR is the first. Both require an
authenticated session.

**Change history.** Registered models (`src/hr/audit.py`) are captured field by field on
every flush into `public.audit_entry`, attributed to the signed-in user (or "System" for
worker jobs) and to how they signed in: `actor_session` (`account` or `app`) and `actor_app`
(for an app session, the app key; NULL when not recorded). Bulk `update()`/`delete()` statements are not captured; call
`src.audit.service.record_change` for those.

| Endpoint                                      | Access and purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/audit/{entity_type}/{entity_id}` | Paginated history, newest first. Readable by anyone who may read the record (module read check). Sensitive field values return `masked: true` with `old`/`new` null unless the reader holds `audit.view_sensitive`. Masking is decided at read time: a change is masked if the row stored it as sensitive or the module marks that field sensitive today, so rows written before a field was marked (stored `sensitive: false`) are still masked. Stored rows are never rewritten. Unknown `entity_type` → 404 |

HR `entity_type` values: `employee` (user id; profile, address, employment, approval
authority), `leave_request`, `absentee_report`, `shift_swap`, `status_report`,
`timesheet` (incl. entries), `parking_permit`, `training_record`, `training_requirement`, `training_lesson`, `training_path`, `training_level_entry`,
`read_sign_document` (incl. versions and confirmations), `employee_document`,
`department`, `grade`, `workflow_template` (incl. steps), `calendar_event`,
`public_holiday`.

**Notifications.** `notify()` writes in-app rows plus an email outbox inside the
caller's transaction; the worker sends email every 30 s (React Email `notification`
template via web-auth, Jinja fallback, delivered through Resend/SMTP) and runs the daily
reminder sweep at 10:00 UTC. Emails carry only a summary and a portal link. Concurrent
ungrouped notices with the same recipient and dedupe key create one inbox record and
at most one email delivery.

**GMS staff notifications** (`src/notifications/gms.py`, no endpoints of their own; people
choose the bell and email per event through `/notifications/preferences`). Eight events:
`gms.forecast_overdue`, `gms.review_requested`, `gms.warning_changed`,
`gms.warning_expiring`, `gms.observation_missing`, `gms.send_failed`, `gms.record_query`,
`gms.nhc_product`. Forecast overdue, warning changed and send failed are urgent (always in
the bell). `review_requested`, `observation_missing`, `send_failed` and `nhc_product` are
grouped: repeats fold into the recipient's unread notification. Recipients come from the
published GMS duty roster; when there is no roster, or it names nobody qualified on shift,
every holder of the relevant permission hears (for a missing hourly observation, all
register staff who may record observations). The warning events are
raised inside the CAP lifecycle transaction; the rest are swept every five minutes by the
worker job `run_gms_notification_sweeps`, each item once (`dedupe_key`).

**Aviation warnings.** `aviationmet.warning_changed` is an urgent bell and email event
for issued, amended and cancelled aerodrome and wind-shear warnings. The issuing
organisation's notification administrators choose the roles in the GAA Admin
**HR Setup → Notifications** tab (`/hr-setup`). Active members with the selected
organisation-wide roles receive both channels, subject to the environment's email
recipient policy. The event has no default roles and no personal email opt-out.
A delayed issue or amendment is skipped after expiry, replacement or cancellation.
A cancellation names the original warning and is useful for one day after cancellation.
Notices link to the aviation warning desk (`/wxproducts/warnings`).

| Endpoint                                                          | Access and purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/notifications?unread=`                               | Own notifications, paginated                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `GET /api/v1/notifications/unread-count`                          | `{count}` for the header badge                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `POST /api/v1/notifications/{id}/read`                            | Mark own notification read; another person's → 404                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `POST /api/v1/notifications/read-all`                             | Mark all own notifications read                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `GET/PUT /api/v1/notifications/preferences`                       | Own bell and email choice per event (leave a channel out to keep it). Lists only the events the caller can receive (#2362): each event's `receivers` in `src/notifications/events.py` names the sender's rule (anyone; live employment; live employment in a GMS department; a live role carrying a sender permission or with a configured role name; active organisation membership), plus holders of the event's default or organisation-chosen recipient roles and any event the caller already has a saved choice for; superusers see every event, so a member of the public sees only public events such as tickets. PUT of an event outside the caller's list → 400 like an unknown key, and nothing is saved; approval events (`email_mutable: false`) cannot be muted by email and urgent events (`urgent: true`, `bell_mutable: false`) cannot leave the bell → 400. Items carry `repeat_count` (grouped events fold into one unread notification) and `urgent`; a notification with the bell off is kept only for its email and never listed or counted |
| `GET /api/v1/notifications/settings?organisation_id=`             | `notifications.manage` in the organisation: every event with effective settings, each with `default_roles` (an urgent event, `snoozable: false`, always tells them, so they show as locked; its `email_enabled` is always true, as is that of an `email_mutable: false` event), plus staff whose email domain is outside `NOTIFICATIONS_EMAIL_ALLOWED_DOMAINS`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `PUT /api/v1/notifications/settings/{event_key}?organisation_id=` | `notifications.manage`: on/off, email on/off, extra recipient roles, title/body Jinja templates (validated), timings (`remind_after_days`, `escalate_after_days`, `expiry_days_before`); an urgent event cannot be turned off or have its recipient roles emptied (409 `urgent_event_not_snoozable`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `GET/POST /api/v1/notifications/snoozes?organisation_id=`         | `notifications.manage`: list active snoozes / silence an event, or one entity of it (`entity_type` + `entity_id` together), until a future `until` (shortened to 7 days from now); unknown event → 404; urgent event → 409 Conflict with `SnoozeRefusalBody` (`detail`, `code` `urgent_event_not_snoozable`) (settings list marks it `snoozable: false`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `DELETE /api/v1/notifications/snoozes/{id}?organisation_id=`      | `notifications.manage`: end a snooze (204); another organisation's → 404                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

Notification settings include `fixed_text` on each event. A value of `true` means
the title and message are fixed. Other settings can still be saved.

Notification dedupe keys include the recipient ID. Keys of up to 300 characters
are stored as supplied after adding the ID. Longer keys are stored as a SHA-256
digest of the complete key, for both individual notices and grouped occurrences.

## HR Contract

All HR routes are under `/api/v1/hr`, require an authenticated session, and are gated
by permission keys from `src/auth/permissions.py` (`tests/auth/test_permission_registry.py`
fails if a key used in code is missing from the catalog). Routers:
`profile`, `rosters`, `calendar`, `timesheets`, `attendance`, `leave-requests`, `shift-swaps`,
`absentee-reports`, `status-reports`, `parking-permits`, `documents`, `workflows`.

`GET /absentee-reports`, `GET /shift-swaps/me` and `GET /status-reports` take
`organisation_id` and then hold only the forms filed in that organisation's departments;
it never adds rows. `GET /status-reports` and `GET /status-reports/{id}` need
`status.report.read`; somebody with only `status.report.create` gets the reports they
wrote themselves, in organisations they work for.

### Roster periods and their actions

Every roster period (`RosterPeriodPublic`) carries `allowed_actions`: `edit` (draft or published), `publish` (draft only) and `close` (published only). It is computed from the status alone; the department scope, the roster rule warnings and the override reason are still checked when the action is taken. The duty roster reads it, so the screen and the API cannot disagree.

### Roster rules (#380)

| Endpoint                                                                                                                      | Permission                                        | Purpose                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `GET/PUT /api/v1/hr/rosters/organisations/{organisation_id}/rule-set`                                                         | organisation-wide `roster.rules.manage`           | The organisation's default roster rules (`source` is `DEFAULT` until saved). A null limit disables a rule |
| `GET /api/v1/hr/rosters/departments/{department_id}/rule-set`                                                                 | `roster.view` in scope                            | The rules that apply: `source` `DEPARTMENT`, `ORGANISATION` or `DEFAULT`                                  |
| `PUT/DELETE /api/v1/hr/rosters/departments/{department_id}/rule-set`                                                          | `roster.rules.manage` in scope                    | Give a department its own rules, or return it to the organisation's                                       |
| `GET /api/v1/hr/rosters/departments/{department_id}/rule-profiles`, `PUT /api/v1/hr/rosters/employees/{user_id}/rule-profile` | `roster.rules.manage` in scope                    | Union coverage and worker type per employee; not for your own record                                      |
| `GET /api/v1/hr/rosters/departments/{department_id}/rule-overrides`                                                           | `roster.rules.manage` or `roster.manage` in scope | Saves made despite warnings: who, when, rules, reason                                                     |
| `GET /api/v1/hr/rosters/departments/{department_id}/rules` (deprecated)                                                       | read `roster.view`; write `roster.rules.manage`   | Old shape mapped onto the rule set: consecutive days and weekly hours; `min_rest_hours` is always null    |

`rule_override_reason` is accepted by publish (`PATCH .../periods/{id}/publish`; the
body is optional and an omitted body means no reason), published-roster edits
(`POST .../assignments/bulk`), CSV and grid import, shift-exchange actions, workflow
actions (`POST /hr/workflows/instances/{id}/actions`), leave actions, timesheet submit
and approve (`PATCH /hr/timesheets/{id}/approve`, optional body), attendance submit and
attendance corrections. Without it, a change that breaks a rule fails with 409 and
`RosterRuleWarningsErrorPublic`; that model is a superset of `ApiError` (`detail`,
plus `code: ROSTER_RULE_WARNINGS`, `context` and `violations` for rule warnings), so
ordinary 409s on those routes keep their shape. A reason containing NUL is a 422; other control characters, Unicode bidi controls, zero-width characters and invisible padding (such as soft hyphens and filler characters) are removed. A text or emoji presentation selector (U+FE0E or U+FE0F) is kept once directly after a character, so "❤️" and keycaps such as "1️⃣" keep their glyph; a run of them, or one at the start, is removed. Zero-width joiners (U+200D) are removed, so multi-person emoji such as family sequences are stored as separate emoji.
Shift definitions carry `break_minutes` (unpaid break, 0 to 240). `DELETE /api/v1/hr/timesheets/{id}` removes the caller's own unsubmitted draft (no approval history), so the editor can replace a draft whose submission was held for rule warnings. It needs `timesheet.submit.self` and live employment in the filing department (403 otherwise); a missing id and another user's timesheet are both 404; a submitted timesheet is 400. Entries are deleted through the ORM, so the change history records the timesheet and each entry; only a superuser can read that trail afterwards, because the record's own access check needs the deleted timesheet. Attendance week
rows, timesheet entries and the timesheet summary carry `overtime_bands` (rate and
hours, no pay). Details: `docs/hr/roster-rules.md`.

### Form prefill endpoints

Read-only helpers that let the HR forms start from stored data. Each returns suggestions; the requester still edits and signs the figures.

| Endpoint                                                    | Permission                  | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/hr/leave/working-days?start=&end=&leave_type=` | `leave.request.create.self` | Working days for the caller (≤ 366 days). Uses the caller's published or closed roster work shifts when the roster covers every day in the range (`method: roster`), otherwise Monday to Friday (`method: weekdays`). Public holidays are excluded and listed; `provisional: true` marks dates HR has not verified. With `leave_type=VACATION`, `suggested_extra_days` (and `suggested_extra_days_note`) counts holidays on would-be working days as a provisional hint for HR; it is never posted to a balance |
| `GET /api/v1/hr/timesheets/prefill?period=YYYY-MM`          | `timesheet.submit.self`     | The caller's published or closed roster work shifts for the month with shift times, scheduled hours and leave/absence availability. `roster_published: false` and no entries when there is none. Rostered days that are public holidays carry `holiday_name` and `holiday_provisional`; `holidays` lists every holiday in the month. Visibility only, no pay rule                                                                                                                                               |
| `GET /api/v1/hr/signed-documents/me?entity_type=`           | authenticated               | Existing list, narrowed to one form type (for example `leave_request`, `timesheet`) before paging                                                                                                                                                                                                                                                                                                                                                                                                               |

### Manual shift attendance

`PUT /attendance` saves actual arrival/departure against a published work roster
assignment. `POST /attendance/{attendance_id}/submit` starts per-shift supervisor
review through the department `TIMESHEET` workflow. Identical saves/submits are
idempotent; changed saves require `expected_revision`, and submitted/approved time
is locked. Existing timesheet self/proxy permissions and subject scope apply.

`GET /attendance/week?day=YYYY-MM-DD` returns the Sunday–Saturday collection,
scheduled context, actual times, break duration, elapsed/net recorded hours and
review status. Overnight grouping uses the roster's local shift-start date.
Approved totals exclude pending/rejected/returned/cancelled records; hours do not
determine payroll. `GET /attendance/week/pdf` renders the same collection in Python
with private/no-store headers. `GET /attendance/review?attendance_id=…` (or
`correction_id=…`) lets the owner, scoped reader/approver or named approver inspect
retained corrections. `POST /attendance/{attendance_id}/corrections` requires a
reason and starts a separate supervisor workflow; original time stays in effect
until approval atomically advances its revision. See [manual attendance](../hr/manual-attendance.md).

### Returned forms

`POST /hr/workflows/instances/{instance_id}/actions` with `action: "RETURN"` sends a
submitted form back to its author and requires non-empty `comments` (the reason;
400 otherwise). The form's `status` becomes `RETURNED` (leave, absentee, shift
exchange, parking, daily status: `RequestStatus`; timesheet: `TimesheetStatus`),
the reason is kept in the approval action log, and the author receives the
`workflow.returned` notification carrying the reason. `RETURNED` is not final,
unlike `REJECTED`: the author edits the form with its normal update route and
resubmits it with its normal submit route, which starts a fresh approval chain
(the returned chain stays as history). A returned timesheet can be resubmitted
unchanged only; there is no timesheet edit route yet, and the generic workflow
route refuses SUBMIT on a returned timesheet instance. `PATCH /hr/leave-requests/{id}/action`
refuses `RETURNED`; returning goes through the workflow action so a reason is
always recorded. Deleting a returned form stays blocked because approval history
is retained.

Named co-approvers on a leave request (`co_approver_user_ids` on
`POST /hr/leave-requests` and `POST /hr/leave-requests/{id}/submit`, so also on
`preview-pdf`, which accepts `LeaveRequestCreate`) are limited to 10 (`maxItems`,
422 above it). Submitting with the requester among them is refused with 400,
whatever the department policy's `allow_self_approval` says. Repeated ids, in any
letter case, become one co-approver step for every HR form (#2273).

### Department calendar

The calendar is the department's own record — meetings, training, inspections, visits,
maintenance windows, deadlines. The duty roster is a **separate layer** read onto the
same calendar; rostered shifts are never copied into `hr.calendar_event`.

| Endpoint                                      | Permission                   | Purpose                                      |
| --------------------------------------------- | ---------------------------- | -------------------------------------------- |
| `GET /api/v1/hr/calendar/events`              | `calendar.view`              | Entries overlapping a date range (≤ 92 days) |
| `POST /api/v1/hr/calendar/events`             | `calendar.event.create`      | Add an entry                                 |
| `PATCH /api/v1/hr/calendar/events/{event_id}` | author, or `calendar.manage` | Edit, or `cancelled: true` to strike it      |

Any member of staff holds `calendar.event.create` and may record what they consider
important; the author may edit or cancel their own entry, and changing anyone else's
requires `calendar.manage`. Entries are **cancelled, never deleted** — the calendar is
a record of what was planned as well as what happened, so cancelled entries are
omitted from reads unless `include_cancelled=true`.

### Employee documents

The initial release supports contracts, identification, certificates, licences,
qualifications and signed forms. Medical, disciplinary, appraisal and `OTHER`
records remain stored but are unavailable through these endpoints, including by
ID. New uploads in those categories are rejected. Generic form attachment fields
are retained for compatibility but non-null values are rejected until the
attachment consumer and its access policy are implemented.

| Endpoint                                          | Access and purpose                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/hr/document-employees`               | Paginated, name-searchable employee choices filtered by active document assignments before counting                                                                                                                                                                                                                                                                                   |
| `POST /api/v1/hr/documents`                       | `hr.document.create` for self; filing for another employee also requires scoped `hr.document.manage`. The file is a PDF or an image (PNG, JPEG, WebP, TIFF); any other type is refused (400) and the message names the accepted formats (ADR-0091)                                                                                                                                    |
| `GET /api/v1/hr/documents`                        | Own documents by default; explicit employee/department filters can only narrow access                                                                                                                                                                                                                                                                                                 |
| `GET /api/v1/hr/documents/{document_id}`          | Same category and scope policy as listing                                                                                                                                                                                                                                                                                                                                             |
| `GET /api/v1/hr/documents/{document_id}/download` | Rechecks access and audits each download (`download`, ids only); private, no-store 307 redirect to a 120-second signed URL; the protection is the signed `attachment` disposition (encoded safe filename) and stored content type, not the `nosniff` header on the redirect itself. Uploads are refused (400) when the bytes or file extension do not match the declared type (#2922) |
| `PATCH /api/v1/hr/documents/{document_id}`        | Subject who uploaded it, or scoped document manager; metadata only                                                                                                                                                                                                                                                                                                                    |
| `POST /api/v1/hr/documents/{document_id}/archive` | Same management check; retains both metadata and stored file                                                                                                                                                                                                                                                                                                                          |

Department readers see only certification, licence and qualification records of
other staff. Scoped document managers see all six launch categories. An employee
can read their own launch-category documents, but can only edit/archive those
they uploaded. Revoked or expired assignments confer no authority over others;
flat role membership is insufficient for cross-employee access. An explicit
department grant can cover a department other than the manager's own.

Lists include `can_upload`; document rows include `can_manage` for UI controls.
Mutations independently recheck permissions. Uploads use multipart/form-data,
accept the existing PDF/image/Word/Excel allowlist, cap file bytes at 25 MiB and
reject empty files or expiry before issue. Titles cannot be blank or null on
update. Category and file bytes cannot be replaced through PATCH.

These checks enforce the current GAA department model, not organisation
isolation. See [organisation boundary](../hr/organisation-boundary.md) for the
separately approved migration prerequisite. Do not enable another organisation
on the strength of these document checks alone.

### Opening leave balance import

| Endpoint                                      | Permission | Purpose                                            |
| --------------------------------------------- | ---------- | -------------------------------------------------- |
| `POST /api/v1/hr/setup/staff/balances/import` | Superuser  | Check, or apply, opening leave balances from a CSV |

The body carries `organisation_id`, a `source` description, an `as_of` date, the CSV
text and `apply`. The CSV needs `employee_number`, `leave_type` and `balance` columns;
other columns (such as names) are ignored and never stored. `leave_type` must be an
exact leave type code, because mapping another system's leave names is a policy
decision HR has not made. With `apply` false the call only reports each row. With
`apply` true nothing is posted unless every row is valid, then every balance is
posted through the leave ledger (`OPENING`, or `ADJUSTMENT` when an entry exists) with
the source and as-of date in the reason and the baseline audit. The ledger has no
separate as-of column yet.

### Clock-in

| Endpoint                                                      | Permission                                                                                                                           | Purpose                                                      |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| `POST /api/v1/hr/attendance/clock`                            | `timesheet.submit.self`                                                                                                              | Record a PENDING arrival, or departure when a shift is open  |
| `GET /api/v1/hr/attendance/clock-punches/pending`             | `attendance.punches.approve` or `.reject` (named supervisor with a live assignment in the punch's organisation, or department scope) | Pending phone punches the caller may review; never their own. Each row names its `organisation_id` |
| `POST /api/v1/hr/attendance/clock-punches/{punch_id}/approve` | `attendance.punches.approve` (named supervisor with a live assignment in the punch's organisation, or department scope)              | Approve a punch; it then counts as attendance                |
| `POST /api/v1/hr/attendance/clock-punches/{punch_id}/reject`  | `attendance.punches.reject` (named supervisor with a live assignment in the punch's organisation, or department scope)               | Reject a punch with a reason; it never counts                |
| `GET /api/v1/hr/attendance/clock-sites`                       | `roster.manage` and `attendance.sites.manage` in the department scope                                                                | List a department's clock points (no tokens)                 |
| `POST /api/v1/hr/attendance/clock-sites`                      | `roster.manage` and `attendance.sites.manage` in the department scope                                                                | Create a clock point; the token is returned once             |
| `POST /api/v1/hr/attendance/clock-sites/{site_id}/rotate`     | `roster.manage` and `attendance.sites.manage` in the department scope                                                                | Replace the token; the old one stops working                 |
| `PUT /api/v1/hr/attendance/clock-sites/{site_id}/active`      | `roster.manage` and `attendance.sites.manage` in the department scope                                                                | Activate or deactivate a clock point                         |

`POST .../clock` takes an optional `idempotency_key` (8 to 100 characters), `device_time`
and `location_accuracy_m` (#3309). A repeat of the same key by the same user answers the
original result with `duplicate: true` and records nothing; another user's identical key
is independent, and a key is forgotten after 48 hours. Every key that receives a punch
result is kept (`hr.clock_punch_key`, #3351): a second key sent within the 60-second
double-scan window answers the existing punch with `duplicate: false`, and a retry of that
second key at any time inside the 48 hours answers the same punch with `duplicate: true`,
never a new punch. Retrying a key at a different clock point answers 409. `device_time` and the accuracy are
stored as evidence only: the punch time is always the server's receipt time. A request
with no key behaves as before.

A clock point proves presence with a static token on an NFC tag or QR poster; only
its SHA-256 hash is stored. A phone punch is **pending** until a supervisor approves
it (ADR-0040): the scan stores a `hr.clock_punch` row and writes no attendance, so
hours and timesheets ignore pending and rejected punches. Approval calls
`save_attendance` as the employee (an arrival creates the record, a departure closes
it), so roster, revision and the supervisor workflow are those of manual attendance.
A departure can be approved only after its arrival; rejecting an arrival also
rejects its pending departure, and the employee may then punch again. Callers
holding `attendance.punches.approve` (approve) or `attendance.punches.reject` (reject) with organisation-wide scope, with department scope for
the punch's department or the employee's current department, or who are the
employee's named supervisor and hold a live assignment of the action's key in the
punch's organisation, may decide. After a department transfer the employee may
still record their own attendance for shifts rostered under the old department
(same organisation only). The employee may also submit that attendance, and propose
corrections to it, for review: the approval is the old department's workflow and
approvers (`require_ready` accepts the roster department only for attendance and
attendance-correction reviews, only for the employee's own record and only within
the same organisation; leave and other forms stay bound to the current department).
Acting for someone else stays bound to the roster department. An arrival only attaches
to a published shift of the department whose clock point was scanned. A departure
closes the employee's open shift wherever it was rostered (so a mid-shift transfer
does not strand it) and is stored with that shift's department, not the scanned
point's; either way the punch department equals the roster department. Nobody may decide their
own punch (superusers included). Approve and reject are idempotent for the same
outcome and return 409 for the opposite one. Arrival needs a published work shift that
started at most two hours ago or ends within the next hour; with none, the call
returns 409 and no shift is invented. A second scan within 60 seconds changes
nothing. The clock point must belong to the caller's own department. `late_minutes`,
`early_departure_minutes` and `overtime_minutes` are informational and not stored.
`ClockResult` gains `punch` (with `status`); `attendance` stays but is a provisional,
unsaved view (`attendance_id` null) until the punch is approved. Terminal punches
come from the terminal import below and do not use this table.

### Terminal punch import

ADR-0040, Decision 4: punches from the fingerprint and fob terminal count as
attendance with no approval step. Every route requires `roster.manage` and
`attendance.terminals.manage` over the department. An upload accepts a ZKTeco ATTLOG text export (device user ID, then
`YYYY-MM-DD HH:MM:SS`, then ignored columns) or a CSV with a `device_user_id,punched_at`
header. Device times are Grenada local and stored as UTC. Only the device user ID and
the punch time are stored, never biometric data. The terminal label is trimmed and
lower-cased; the trimmed, lower-cased label is part of the dedupe key.

| Endpoint                                                         | Permission                                                                                                              | Purpose                                                                                                                                                                      |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/hr/attendance/terminal-users`                       | `roster.manage` and `attendance.terminals.manage` in the department scope                                               | List a department's device ID mappings                                                                                                                                       |
| `POST /api/v1/hr/attendance/terminal-users`                      | `roster.manage` and `attendance.terminals.manage` in the department scope and `timesheet.submit.proxy` for the employee | Map a device user ID to an employee of the department with a live employment (one ID per person, one person per ID)                                                          |
| `DELETE /api/v1/hr/attendance/terminal-users/{terminal_user_id}` | `roster.manage` and `attendance.terminals.manage` in the department scope                                               | Remove a mapping; a mapping outside the caller's scope answers 404, as a missing one does                                                                                    |
| `POST /api/v1/hr/attendance/terminal-imports`                    | `roster.manage` and `attendance.terminals.manage` in the department scope                                               | Upload an export (multipart `file`, `department_id`, `terminal` label). Returns counts per outcome for this upload and its attention rows (UNMAPPED, NO_SHIFT, REFUSED) only |
| `GET /api/v1/hr/attendance/terminal-punches`                     | `roster.manage` and `attendance.terminals.manage` in the department scope                                               | Punches needing HR attention (UNMAPPED, NO_SHIFT, REFUSED by default), filtered and paged in SQL                                                                             |
| `POST /api/v1/hr/attendance/terminal-punches/reprocess`          | `roster.manage` and `attendance.terminals.manage` in the department scope                                               | Decide again a department's UNMAPPED, NO_SHIFT, REFUSED and PENDING punches, oldest first, at most 1000 per call. `remaining` counts candidates beyond the cap               |

Proxy authority: every write (an arrival, a departure, a mapping) needs the HR actor to
hold `timesheet.submit.proxy` and to pass `can_act_on_user` for the employee, including
for their own punches. Without it nothing is written for anyone, and the punch is
REFUSED with a plain detail. Once the authority is granted, reprocess decides it again.

Each new punch is decided in time order for its person, each in its own transaction:

- **UNMAPPED**: the device ID has no mapping in the department. Held for HR.
- **REPEAT**: within 5 minutes (inclusive) of the person's last accepted scan. Ignored.
- **ALREADY_RECORDED**: the scan is within 15 minutes (inclusive) of an arrival already
  recorded on the open shift, or of a recorded arrival or departure, and the normal
  decision would find no shift for it. No second record is written.
- **RECORDED, departure**: the scan closes the person's open shift (an arrival with no
  departure, within 24 hours) when it is before the midpoint between that shift's
  scheduled end and the next rostered shift's start. With no next shift, any scan
  closes it. The midpoint rule, rather than "nearer the end", is used because a seamless
  handover has end equal to next start. A scan at or after the midpoint is an arrival,
  and the open record stays open for HR.
- **RECORDED, arrival**: a published work shift matched by the phone clock-in window
  (two hours before to one hour after the start, through the end plus one hour). The
  scan must not be nearer the shift's end than its start, and no earlier punch of the
  same device may be undecided (UNMAPPED or PENDING) within 24 hours. A NO_SHIFT punch
  is a final answer for HR and does not hold later arrivals.
- **NO_SHIFT**: no published work shift matches, the scan is nearer the end, or an
  earlier punch is undecided. Held for HR, never invented.
- **REFUSED**: a write was refused (for example proxy authority or the shift is already
  submitted or approved). The message is kept in `detail`, and the rest of the upload
  still imports.

Writes go through `save_attendance` as the employee, so roster, revision and audit are
the phone-punch approval path. The import marker `Terminal import: <label>` is appended
to the record's notes (the employee's notes are kept), so an approver sees the source.

A re-upload of the same file with the same terminal label imports nothing twice; the
unique key is department, terminal label, device ID and punch time. An upload is at most
1 MiB and 1000 lines; bad lines are returned with their line numbers and do not stop
the others. Mappings and roster changes are applied by reprocess, not on upload.

### Roster rule limits and check

| Endpoint                                                   | Permission                              | Purpose                      |
| ---------------------------------------------------------- | --------------------------------------- | ---------------------------- |
| `GET /api/v1/hr/rosters/departments/{department_id}/rules` | `roster.view` in the department scope   | Read the department's limits |
| `PUT /api/v1/hr/rosters/departments/{department_id}/rules` | `roster.manage` in the department scope | Replace the limits           |
| `GET /api/v1/hr/rosters/periods/{period_id}/rule-check`    | `roster.view` in the department scope   | Violations for one period    |

### Public holidays

| Endpoint                                                 | Permission                      | Purpose                                                                                                                                             |
| -------------------------------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/hr/rosters/public-holidays`                 | `roster.view`                   | List holidays, optionally by `year` (2000-2100; outside that range returns 422)                                                                     |
| `POST /api/v1/hr/rosters/public-holidays`                | global `roster.holidays.manage` | Add a holiday (optional `source`, `needs_verification`)                                                                                             |
| `PUT /api/v1/hr/rosters/public-holidays/{holiday_id}`    | global `roster.holidays.manage` | Edit name, date, source or verification flag; a date already in use returns 400                                                                     |
| `POST /api/v1/hr/rosters/public-holidays/provisional`    | global `roster.holidays.manage` | Add the provisional Grenada calendar for `year` (2000-2100), skipping dates already present; rows carry `source` "provisional - verify with GAA HR" |
| `DELETE /api/v1/hr/rosters/public-holidays/{holiday_id}` | global `roster.holidays.remove` | Remove a holiday                                                                                                                                    |

Limits are `min_rest_hours`, `max_consecutive_days` and `max_weekly_hours`, stored
on `hr.department_policy`. A null limit disables that rule and no defaults are
assumed, because GAA HR has not confirmed any values. The check is warn-only: it
never blocks saving, publishing or swaps. It also reads neighbouring published
periods so a run or rest gap that crosses a period boundary is seen. Weeks run
Sunday to Saturday by shift start date. Publishing also runs the check and records any
warnings on the `PUBLISHED` revision (summary and a `rule_warnings` snapshot entry,
present only when there are warnings; the reason given for publishing despite them is
read only in the override log, `rule-overrides`); a shift exchange can be checked with `GET /api/v1/hr/shift-swaps/{shift_swap_id}/rule-check`,
which reports only the breaches the exchange would introduce for the two employees
(visible to them and to `roster.view` holders in the department) and never blocks
approval; the approvals inbox shows it for shift exchanges. Changes
to the limits are audited under entity `roster_rules` for the department.

### Roster calendar feed

| Endpoint                             | Permission                                                | Purpose                                              |
| ------------------------------------ | --------------------------------------------------------- | ---------------------------------------------------- |
| `GET /api/v1/hr/rosters/assignments` | none for `scope=me`; `roster.view` for `scope=department` | Rostered days in a range, expanded to concrete times |

Draft periods are returned only to callers holding `roster.manage`, flagged
`is_draft: true`. For everyone else a roster is not real until it is published.

Roster period/grid, calendar entries and roster-linked timesheet entries include
`availability`: `SCHEDULED`, `ABSENT`, `PARTIAL_ABSENCE`, or `LEAVE`. This is a
read projection of approved absentee/leave records; the stored shift code and
timesheet hours remain unchanged. Linked workflows must still be approved;
cancelled, returned, pending and rejected reports do not supply approved markers.
Legacy approved records without a workflow remain supported. Absence matches
employee, filing department, local shift-start date and optional expected shift;
paired absence times distinguish partial absence. Full absence takes precedence
over leave, then partial absence. The department roster/grid/calendar reads check
the caller's scoped `roster.view` access. No reason or medical notes are exposed
by this projection. Saturday night keeps its Saturday assignment date even when
the scheduled end is Sunday. The grid keeps the shift code and marks an approved
exception; the calendar's Leave & absence view also includes these exceptions.

Bulk assignment saves retain existing IDs so repeated grid saves/imports do not
break timesheet or attendance links. They reject duplicate employee/date cells,
unknown shift codes, dates outside the selected period, closed periods, and
overwriting a cell owned by a different period. Amend the original period instead
of importing an overlapping period over its assignments.

Once attendance exists, bulk saves may retain the shift and update remarks but
cannot replace its shift code. Material catalogue timing/category changes are
also blocked for shifts with linked attendance; use a new code for future
schedules. Exchange approval and reversal apply the same recorded-attendance
guard. These checks preserve historical scheduled and actual times together.

### Local wall-clock times

`starts_at_local` / `ends_at_local` on both the calendar and roster feeds are ISO-8601
**without an offset**. They are department-local wall-clock times, the frame the shift
catalog and the printed roster already use: a 05:30 morning shift is 05:30 on the wall
in Grenada. They are deliberately **not** `UtcDateTime` — stamping them UTC would move
every shift four hours. Real timestamps (`created_at`) remain `UtcDateTime`. On write,
an offset supplied by a client is dropped rather than converted, so one calendar never
carries two time bases.

## Barrels Events

`/api/v1/events/*` (ADR-0016; `events` schema in the main database, ADR-0003). Settlement `online_payments` description now says orders and the ledger are compared, not joined (wording only, no shape change).

| Access                                           | Endpoints                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public (an Events token personalises)            | `GET /listings` (`when`, `category`, `parish`, `price`, `tag`, `q`, `organiser`, `limit`, `offset`), `GET /listings/{slug}`, `GET /organisers/{slug}`, `GET /groups`, `GET /groups/{slug}`, `GET /people/{handle}`, `POST /suggestions`                                                                                                                                                                                                      |
| Events member                                    | `POST /manage/organiser`, `GET`/`PATCH /me/profile`, `GET /me/plans`, `GET /me/network`, `PUT`/`DELETE /listings/{slug}/rsvp` and `/save`, `PUT`/`DELETE /organisers/{slug}/follow`, `PUT`/`DELETE /groups/{slug}/membership`, `POST /connections`, `POST /connections/{id}/accept`, `DELETE /connections/{id}`, `PUT`/`DELETE /blocks/{handle}`, `POST /reports`, `GET`/`POST /threads`, `GET /threads/{id}`, `POST /threads/{id}/messages` |
| `events.organiser.manage` + organiser membership | `GET /manage`, `POST /manage/listings`, `PUT /manage/listings/{id}`, `GET /manage/{id}/activity`                                                                                                                                                                                                                                                                                                                                             |
| `events.moderate`                                | `GET`/`PATCH /moderation/reports`, `GET`/`PATCH /moderation/suggestions`, `GET /moderation/organisers` (pending only)                                                                                                                                                                                                                                                                                                                        |

Prices are integer minor units (`price_from_minor`, tier `price_minor`); datetimes are UTC and
clients render Grenada time. Direct threads open only between accepted connections or members
of a shared group, and the rule is re-checked on every send; blocks hide both members from
each other.

## Public CAP Feed Contract

Public CAP routes are mounted outside `/api/v1`. They expose **only `scope == Public`
alerts** — Restricted/Private alerts (and their raw XML snapshots) are never served on
these anonymous endpoints:

| Endpoint                                              | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/cap/warnings`                               | Active public messages grouped by hazard, with `activeCount` counting Actual messages only; each carries `status`, `product` (`Outlook`/`Watch`/`Warning`/legacy `Advisory`) and `colour` (`green`/`yellow`/`orange`/`red`), null when not set. Exercise messages remain in groups for labelled drill display but do not set the public status line. `later` names what starts later (`PublicWarningLater`: the same fields with `starts` and `group`), never counted.                                                                                                                                                                              |
| `GET /api/cap/event-icons`                            | OASIS event term and OCHA Humanitarian Icon of each GMS catalogue event (`event` lower case, `code`, `term`, `icon` as `view_box` plus `shapes` of `path`/`circle`/`rect` with plain attributes, null when the term has no OCHA icon), a `fallback` for free-text events, and the credit (`Source: OCHA`, CC BY 3.0 IGO). While the `cap-oasis-event-terms` flag is off: `enabled: false`, no items. Kept eight seconds, and a day during an outage.                                                                          |
| `GET /api/cap/latest-active`                          | Active published alerts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `GET /api/cap/alerts`                                 | Published, expired, and cancelled alerts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `GET /api/cap/past`                                   | Expired and cancelled alerts, including naturally expired messages; a replaced message carries `replaced_by_identifier`, and a cancelled message carries `cancellation_reason` when its CAP Cancel includes a note                                                                                                                                                                                                                                                                                                                |
| `GET /api/cap/alerts/{identifier}`                    | Public alert by CAP identifier; `replaced_by_identifier` links an earlier message to its published Update, and `cancellation_reason` exposes the Cancel note                                                                                                                                                                                                                                                                                                                                                                      |
| `GET /api/cap/alerts/{identifier}/attachments/{kind}` | Only published, expired or cancelled Actual public alerts qualify. Other alerts return 404. For `pdf`, `social` or `map`, the redirect points to a private object URL valid for 60 seconds, which stays usable for that time after a visibility change. Outdated pictures return 404. Once a warning is cancelled, replaced or ended, pictures with no recorded state or successful job also return 404. Redirects and 404s send `Cache-Control: no-store`. After a redirect, storage returns its own missing-object response. |
| `GET /api/cap/alerts.geojson`                         | Active Actual alerts as GeoJSON; exercises are excluded                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `GET /api/cap/active-map`                             | Active Actual alerts as GeoJSON for map consumers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `GET /api/cap/rss.xml`                                | Active Actual alerts plus Actual Cancel messages published within 24 hours; exercises are excluded                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GET /api/cap/{identifier}.xml`                       | Latest CAP XML snapshot for an identifier                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

Worker results use the attachment route. Previously stored job URLs are unchanged.

Every successful answer above except `warnings` and the attachment redirect (both
`no-store`) sends `Cache-Control: public, max-age=8, must-revalidate, stale-if-error=0`, so Cloudflare may keep
it for eight seconds and never serves an older one while the origin fails: a reader gets an
error and must try again
(`docs/operations/cloudflare-storm-cache.md`). RSS and GeoJSON say when they were written: RSS in
`description` and `lastBuildDate`, GeoJSON in `generated_at` (UTC). RSS has 200 entries at
most: the newest 100 warnings and the newest 100 cancellations, so neither takes the other's place. Errors carry no
cacheable header.

CAP management routes are under `/api/v1/cap` and require authenticated users plus permission checks.

`GET /api/v1/cap/alerts/{id}/delivery` requires `cap.alert.read`. After the email job succeeds, its `recipients` field gives four counts. `waiting` includes scheduled retries. `accepted` means the mail service accepted the email. `failed` counts final failures. `skipped` counts mail set aside without sending. No addresses, subjects or service messages are returned.

Waiting mail makes the status `running`. Otherwise the first positive count in the order accepted, failed, skipped gives `succeeded`, `failed` or `skipped`. No subscribers gives four zeros and `succeeded`. If all queued rows are gone, the status stays `succeeded` with `recipients` set to null. Other channels and email jobs that have yet to succeed also have null counts. `POST /api/v1/cap/alerts/{id}/delivery/{channel}/retry` requires `cap.delivery.retry` and returns 409 when the job succeeded, even if all its emails failed.

`POST /alerts/{id}/publish` accepts only an `APPROVED` alert with a recorded approval, which the author may give (409 otherwise; owner decision 2026-10-23, ADR-0023 amendment). `POST /alerts/{id}/reviews` (`{"outcome": "reviewed" | "changes_requested", "note": "..."}`, permission `cap.alert.review`, split from `cap.alert.approve` in #3424) records an optional colleague review by someone other than the author (403 for the author, 409 unless the alert is Submitted or Approved); it never changes the alert's state. Asking for a review is the submit step; `POST /alerts/{id}/emergency-publish` (`{"reason": "..."}`, permission `cap.alert.publish_emergency`) publishes a Draft, Submitted or Approved alert without approval and records an `emergency_publish` audit event (ADR-0023). A failed duty-supervisor notice about a schema mismatch is logged and never stops the send, publish or cancel. Editing a Submitted or Approved alert returns it to `DRAFT`.

`GET /api/v1/cap/gms-catalogue` (permission `cap.alert.read` or `app.weather.access`, either desk) returns the GMS warning catalogue: the hazard groups and event names, the category labels (`category_labels`: a list of `{key, label}` objects, one per CAP category), the parish geocodes (`ISO3166-2:GD`), and the product and colour rules (MeteoAlarm awareness code and CAP severity per colour). It is read-only; the desk reads it instead of keeping its own copy. The rules change only through a reviewed code change.

A normal publish checks the generated XML against the official OASIS CAP 1.2 schema (`src/cap/standards`) and refuses a non-conforming document with 422 (the message begins `CAP XML does not conform`). Emergency publish (`POST .../emergency-publish`) and cancellation (`POST .../cancel`) are never blocked by a schema mismatch: the warning goes out, the mismatch is recorded in the audit entry (`schema_mismatch`), logged as an error, and sent to the duty supervisor. This is an audited path, not an approval bypass. When an emergency publish goes out past a mismatch, the response's `snapshot.schema_mismatch` carries the first problem (null otherwise), so the desk can say the warning was published with a format problem.

**The version that was read (#4753).** The staff reads of one warning, and the answers of the calls that change it, carry `content_version`: a fingerprint of what the warning says (null in lists; the public routes leave it out). Submit, approve, publish and emergency publish take it back as the optional `expected_content_version`. When the saved warning says something else, the answer is 409 with the code `CAP_ALERT_CHANGED`: nothing changes and no audit entry is written. The comparison runs under the same row lock as the change of state, so an edit cannot slip in between. Submitting, approving and reviewing do not change the version, so one read serves all three steps, and a colleague's approval does not stop an emergency publish. Treat the value as opaque: a release of the API may compute it differently, so after this 409 read the warning again and go on with the new value.

The field is optional, and a call without it (or with null or an empty value) works as before. Decision of 22 December 2026: it may become required for submit, approve and publish when every client sends it, as a breaking change with its own pull request. It never becomes required for emergency publish: a client that could not read the version must still get a warning out. Cancel and expire take no version: a published text cannot be edited, and a cancellation must not be held up.

`GET /api/v1/cap/alerts` (permission `cap.alert.read`) lists the staff's warnings, filtered by `lifecycle_state`. `exclude_cancel=true` leaves Cancel messages out: they stay `PUBLISHED` for good, so the published warnings in force are `lifecycle_state=PUBLISHED&exclude_cancel=true`, not the newest published messages.

`POST /api/v1/cap/alerts/{id}/updates` (permission `cap.alert.create`) starts an Update of a published Alert or Update: a Draft with `msg_type: Update` that copies the content, keeps the status, sender and scope, and references the original (its stored `sent`, exactly). It goes through the normal approval; publishing it supersedes the original, and the published Update also names every earlier unexpired message of the warning after it (#913). An Alert takes no references (422 on submit and publish; an imported one keeps its sender's). Identifiers and senders written here follow the CAP character rules, no spaces, commas, `<` or `&` (422 on save, submit and publish; an import keeps what its sender wrote, and a warning that is out can always be cancelled). 201 for a new draft, 200 with the existing one when an Update of that alert is already being prepared (draft, submitted or approved). 409 when the alert is not published, is not an Alert or Update, or was imported; 422 when it does not follow the CAP 1.2 schema. The original's audit trail records `update_started`.

CAP feed sources (`GET /api/v1/cap/feeds` needs `cap.feed.read`, `POST /api/v1/cap/feeds`, `PATCH /api/v1/cap/feeds/{id}`, permission `cap.feed.manage`; `DELETE /api/v1/cap/feeds/{id}` needs `cap.feed.delete`, split in #3424) accept only an https URL on port 443 (an explicit `:443` is fine) with a host and no credentials, and no literal private or local host. `PATCH` checks the URL only when it changes. A feed saved on plain http earlier is flagged (`insecure_since`, `grace_ends_at`, `grace_expired` on `CapFeedImportPublic`), keeps being fetched for 14 days from the flag, then is skipped (`last_error` `plain http no longer allowed`) and not deleted. The check runs at save and does no DNS lookup. A refused URL is a 422 with one generic message that does not name the host. A feed's `last_error` is a generic class message (`host refused`, `could not fetch` or `ingest failed`); the detail is in the server log.
`PATCH /api/v1/cap/settings` accepts `sender` only within the CAP character rules (no spaces, commas, `<` or `&`), `web` only as one https address and `contact` only as plain text (no control characters, line breaks or angle brackets); other values are a 422. Settings changes are recorded in the CAP audit trail as changed field names with old and new values, except `signing_certificate_ref`, which is masked.

An import (`POST /api/v1/cap/alerts/import`, feeds too) is refused only when it is malformed XML or contains a DTD (400). Any other problem is stored: `schema_conformant: false`, with every problem in `schema_error`. An import changed to be storable is flagged the same way and lists each change. `import_source` is `feed` or `manual`. Publishing an imported alert, normally or in an emergency, needs `confirm_imported: true` in the request body (409 without it). Save-time checks (422, naming the value): a `responseType` outside the nine CAP values, a `language` that is not an xs:language tag, a `web` address with spaces, quotes or angle brackets, a character XML cannot carry (vertical tab and form feed become newlines), and a non-finite altitude, ceiling or coordinate. The import body is capped at 5 MB.

CAP XML signing (ADR-0089, #914) is off unless `CAP_SIGNING_CERT` and `CAP_SIGNING_KEY` are set. When on, publish signs the XML and verifies the signature before storing it; a certificate outside its validity dates counts as a failure. A failed normal publish answers 503 (the message begins `The alert was not published: CAP XML signing failed`) and nothing is sent. Emergency publish and cancellation go out unsigned instead: the emergency publish response has `snapshot.signing_failed` (the class of problem), the audit trail gets a `signing_failed` entry and the duty supervisor is notified. `CapAlertPublic` and the public `CapAlertPublicView` carry `signed` and `signing_failed` (booleans), and so does the CAP webhook body (`docs/api/cap-webhooks.md`); the XML never carries a failure marker.

`sent` is the time an alert went out: publish (normal and emergency) stamps it, and so do cancellations. The drafting time is not kept. The CAP settings `wmo_oid` must be a WMO OID of the form `2.49.0.1.<country>.<authority>` (digits and dots only); anything else is a 422.

The public routes (`/api/cap/alerts`, `/alerts/{identifier}`, `/past`, `/latest-active`) return `CapAlertPublicView`, which drops `schema_conformant`, `schema_error`, `import_source`, `created_by_user_id` and `updated_by_user_id` (who created or changed an alert is not public). `note` stays: the CAP XML publishes it too. Staff routes return the full `CapAlertPublic`. `GET /api/v1/cap/alerts/by-identifier/{identifier}` (`cap.alert.read`) is the staff detail lookup by CAP identifier, including drafts and imports. `GET /api/v1/cap/alerts/{alert_id}/xml` (`cap.alert.read`) returns the CAP XML of any alert, whatever its status or scope (the public XML feed serves Actual, Public only); the latest snapshot, or an unsigned preview for an alert never published. `GET /api/v1/cap/alerts/{alert_id}` also fills `cancelled_by_identifier` (and `replaced_by_identifier`) from the published Cancel or Update message that references the alert. Staff alerts carry `allowed_actions`: the actions their `lifecycle_state` allows (`submit`, `approve`, `publish`, `emergency_publish`, `cancel`, `expire`), from the table in `src/cap/transitions.py`. It depends on the state only, so the permission and approval-policy checks still apply when an action is requested. Staff alerts also carry `self_approved`, `review_pending`, `reviewed_by_user_id` and `reviewed_at` (ADR-0023 amendment, 2026-12-20): the author approving their own warning is allowed only while the `cap` approval policy sets `allow_self_approval`, otherwise 403 with code `CAP_SELF_APPROVAL_NOT_ALLOWED`; a self-approved warning publishes at once and `POST /api/v1/cap/alerts/{alert_id}/reviews` with `reviewed` from someone other than the author (`cap.alert.review`) ends `review_pending`, also after it is published. `GET /api/v1/cap/alerts?review_pending=true` lists the warnings still waiting. Everyone who saved an edit counts as an author, like the creator: they may approve only while the policy allows and may not review; `GET /api/v1/cap/alerts/{alert_id}` returns them as `author_user_ids`, and says in `self_approval_allowed` whether today's policy lets an author approve their own (set on that read only, false elsewhere; the approve call decides). Duplicating an Exercise or Test keeps that status; any other copy starts with status Draft.

Feeds and URL imports are fetched only over https (plain http only for a registered feed that uses it), through a helper that connects to the address the host check validated, rebuilds the URL from parsed components, does not follow redirects, and caps the body at 5 MB.

Save-time checks (422, naming the value): `responseType` must be one of the nine CAP values, `language` must be an xs:language tag, and `web` must be one address with no spaces, quotes or angle brackets.

`GET /api/v1/cap/statistics?start=&end=&hazard=` (permission `cap.alert.read`) counts published warnings (`published_at` set, so expired and cancelled ones count; status `Actual`, message type `Alert`; updates, cancellations, exercises and tests are left out) by CAP event (`by_hazard`, only events that occur), GMS colour (`by_colour`: green, yellow, orange, red and `unassigned`, always all five; a warning counts once, at its highest colour across its information blocks, so the colour table adds up to `total`; the `awareness_level` value is read with the spellings `levels.parse_awareness` accepts, so surrounding whitespace (any Unicode space, including no-break and ideographic spaces) and the case of the colour word do not matter; an Outlook block (its last `GMS:product` is `Outlook`) has no colour, so its `awareness_level` is not counted, as the public feed reads it; a block whose stored parameters are not a JSON array, such as null, has no colour; within one block the highest `awareness_level` value counts, whereas the public feed's `levels.read_level` takes the last, so the two differ only when a block repeats the parameter), parish (`by_parish`: the seven catalogue parishes and `no-parish`, always all eight) and month (`by_month`, every month in the period, keys `YYYY-MM`). `start` and `end` are Grenada-time days, inclusive; they default to twelve months back and today (a default start is never before 2000-01-01, so `end` alone works for an early end date), and the response echoes the period used. `hazard` is an exact CAP event. A warning counts once in `total` and `by_colour` however many information blocks or areas it has; a warning with several hazards (one per information block) counts once in each hazard, and one covering several parishes counts in each. 422 when `start` is after `end`, when `start` is before 2000-01-01, when `end` is more than a year after today, or when the period is longer than 3660 days (about ten years), where the length is `end` minus `start` in days. `GET /api/v1/cap/statistics/export.csv` takes the same parameters and returns the same counts as `text/csv; charset=utf-8` with an attachment filename, columns `table,key,label,count` (first data row is the total); text starting with `=`, `+`, `-` or `@` is prefixed with `'` so a spreadsheet does not run it. The warning desk downloads it through `/desk/statistics/export`.

The integrations response (`GET /api/v1/cap/integrations`) lists `publish_channels`: MQTT always reports `not_configured` and no job is queued for it; WIS2 reports `not_configured` until `WIS2BOX_CAP_TOPIC_HIERARCHY` and a wis2box storage target are both set (it is off by default), and only then is a `publish.wis2box` job queued. Each MQTT broker row carries `delivery: not_configured`.

CAP webhooks are staff routes, not public or unauthenticated ones: `POST /api/v1/cap/webhooks` (201) and `PATCH /api/v1/cap/webhooks/{id}`, and `POST /api/v1/cap/webhooks/{id}/rotate-secret` (200; optional body `CapWebhookRotate` with `overlap_hours`, default 72, 0 to 720; 0 drops the old secret at once; an empty body means the default, and the request type is the named object, never null), all under `cap.webhooks.manage` (reading the integrations page, `GET /api/v1/cap/integrations`, is `cap.integrations.read`; both split from `cap.integrations.manage` in #3424). The target URL must be https on a public host; the outbound-webhook guard checks it on create and on a changed URL, a refused URL is a 422 with one generic message, and `publish.webhooks` checks it again before each POST. Create returns the signing secret once (`signing_secret` on `CapWebhookCreated`); no read or update returns it. Rotate returns the new secret once (`CapWebhookRotated`) and keeps the previous one valid until `previous_secret_expires_at` (shown on `CapWebhookPublic`); `X-Cap-Signature-V2` then carries a signature for each secret (receiver guide: `docs/api/cap-webhooks.md`). Disable with `status: INACTIVE`.

Only Public alerts with `status=Actual` create CAP publish side-effect jobs. The
worker also skips previously queued jobs for any other status or scope, so an
Exercise/Test/System or Restricted/Private message cannot reach webhook or other
publish handlers through the job outbox. Public
JSON alert routes retain CAP status so the GMS site can label drills. The XML by
identifier is served for Actual messages only (a public Exercise, Test or System
message answers 404), and RSS and GeoJSON omit them too.
RSS cancellation retention is 24 hours, so consumers needing guaranteed complete
message history must use a durable CAP delivery integration rather than treat RSS
as an event log.

An authored CAP alert may cite one exact published weather bulletin revision in
each info block. The optional `GMS:source-bulletin-kind`,
`GMS:source-bulletin-id` (canonical UUID), and
`GMS:source-bulletin-revision` (positive integer) CAP parameters must appear
together, once each. Validation checks the reference's shape but does not read
the separate wxproducts database, so publication is independent of bulletin
availability. The link does not publish, withdraw, or cancel either product.

**GMS product and colour transition.** The current, unmerged implementation
reads `GMS:product` (`Outlook` | `Watch` | `Warning` | legacy `Advisory`) and
`awareness_level` from CAP `<parameter>`s. It binds colour to CAP severity and
omits colour for Outlook. GMS has since chosen a 4 × 4 impact × likelihood
matrix for every product, including Outlook; colour and CAP severity must be
assessed independently. This contract must be revised before the level model
is released. Alerts without `GMS:product` currently validate with a warning.

## Webhooks

`POST /api/v1/webhooks/resend` receives Resend delivery events. It is excluded from OpenAPI. If `RESEND_WEBHOOK_SECRET` is set, Svix signature headers are required and verified. If the secret is not set, a local stack accepts events and logs a warning; every other environment rejects them (401, fail closed).

- `POST /api/v1/billing/webhooks/stripe` receives Stripe snapshot events and is
  excluded from OpenAPI. It verifies the raw request body against the
  `Stripe-Signature` header with `BILLING_STRIPE_WEBHOOK_SECRET`, including Stripe's
  five-minute timestamp tolerance. Missing configuration returns 503; unsigned,
  stale, malformed, or tampered events return 400. Valid events are logged only in
  this proof—there is no subscription persistence or entitlement provisioning yet.

## Current Gaps

These are not implemented as universal API contracts yet:

- Propagating the request ID into ARQ jobs (each enqueue site must pass it; not done yet).
- RFC 7807 Problem Details.
- Idempotency keys on every write (`Idempotency-Key` is honoured only by the routes that document it, through `src/idempotency.py`).
- Global response validation middleware.
- API deprecation headers or a formal deprecation policy.
- Contract tests against generated clients.

Do not claim these exist in downstream docs until the code implements them.

### HR dashboard

`GET /api/v1/hr/dashboard` requires an authenticated, active account. It returns the current user's recorded vacation balance (null when absent), recent personal HR records and open-request count, published roster entries for the active employment department, and permission-scoped actionable approvals. A superuser without employment sees organisation-wide roster and employment counts; an ordinary account without employment sees only its own records. Dates use America/Grenada. Roster entries describe scheduled work/time away, not observed attendance. No sample statistics or inferred leave entitlement are returned.

### HR leave ledger (2026-09-25)

Leave balances come only from the append-only `hr.leave_balance_event` ledger, written through `src/hr/leave/ledger.py`. Each entry has an `entry_kind` (`OPENING`, `ADJUSTMENT`, `APPROVAL_DEBIT`) and a per-employee, per-leave-type `sequence`; the latest sequence is the current balance. A leave request can be debited once, whether approved through a workflow or the legacy action route; a repeated or concurrent approval posts nothing further. `GET /api/v1/hr/profile/me` returns `leave.balances` as decimal day strings from the ledger, matching the dashboard's `vacation_balance`. `leave.unverified_carry_over` (formerly `carry_over`) shows legacy carry-over days that have not been reconciled and are not part of the balance (policy rule GAA-LV-VAC-CARRY-01). Apply Alembic migration `c9d0e1f2a3b4` before deploying; it stops, listing the request IDs, if any request already has more than one debit.

### Employee membership and account security

Employment records may represent confirmed department/grade membership with a null employee number or employment type. `EmploymentPublic` includes `grade`, `supervisor_name` and `details_complete`; clients must display unknown fields explicitly rather than infer values. `EmploymentPublic`, `EmploymentRecordPublic` (the admin read) and `EmploymentUpdate` carry `end_date` (last day of employment, #797; null clears it, and it cannot precede `start_date`). That date is the last day of employment: roles work through it and stop at midnight Grenada time after it, and a daily job then sets the status to `TERMINATED`. Changing an end date (setting, moving or clearing it) on someone who holds live organisation-wide roles needs organisation-wide `hr.employment.manage` (403 otherwise). A change of `department_id` to another department ends the person's live roles in that organisation (#797); see `docs/api/hr-reference.md` (Ending employment). `GET /api/v1/auth/users/me/security` returns current-account security status and active-session metadata (app, client type, recorded `user_agent` and `ip_address`, last-used and expiry times), never bearer tokens, session secrets or TOTP secrets. The IP and user agent are shown only to the account owner so they can recognise their own devices. Each session carries `current_sign_in` (default false): true for every app opened in the browser that asks, with this sign-in or an earlier one there, so a page can end the other devices and keep this browser signed in. The response also carries `password_changed_at` (null until the password is next changed, reset or set up after the column shipped). It also carries `password_proof_fresh` (#3078): true when this session may add a first password with no emailed code. Password and Google sign-in remember the browser/OS family of each device (`user.known_device_keys`, capped at 20); a sign-in from an unfamiliar family after the first ever device emails the account owner a "New sign-in" alert in the background, linking to `/sessions`. Alert failures are logged and never block sign-in. Existing `/auth/users/me/security/2fa/setup` and `/auth/users/me/security/2fa/activate` endpoints provide enrollment; setup rejects an already-enabled authenticator. For a privileged account (`privileged_mfa.is_privileged`) setup also emails a one-time code to the account (issue #625): setup returns `email_code_required: true`, and activate needs that code as the optional `email_code` field alongside the TOTP `code`. Wrong or missing codes are 400; five wrong codes lock the enrolment for 30 minutes and setup then starts again. Setup is limited to three codes per account in 15 minutes and ten per 24 hours (429); a code counts only once its email is sent. The code expires after ten minutes. Changing the email of a privileged account with no authenticator is refused (403, `email_change_blocked`).

Managed HR workflows must be created through their form submission endpoints. Public generic workflow creation cannot attach a new workflow to a managed HR record. Finalization validates the record's authoritative workflow and department before status or balance changes. The dashboard honours `roster.view` for department data and preserves personal roster access when that permission is absent.

HR form submission dates: leave, shift swap, absentee, daily status and parking public responses include nullable `submitted_at`, projected from the linked workflow (including list and mutation responses). Timesheets retain their existing field. Missing legacy timestamps remain null; creation/update dates are never substituted. Printable HR documents and submission lists display the date in America/Grenada, with drafts marked Not submitted and missing historical dates marked Not recorded. Signature lines remain unsigned.

### Registration approval and recovery

Passwords are limited to 72 bytes of UTF-8 (the bcrypt limit; bcrypt 5 raises above it instead of truncating). Every field that sets a new password (`password` on user create, admin update and register; `new_password` on change, reset, setup, activation and email confirm) answers 422 "Password is too long: it must be at most 72 bytes" above it; accented letters and emoji use two to four bytes each. Login and verification fields are not limited this way: an over-long attempt is an ordinary failed sign-in. Accounts whose password was set earlier and exceeds 72 bytes keep working, because only the first 72 bytes were ever hashed and verification reads the same 72 bytes.

Public sign-up no longer creates accounts from a password (#958). `POST /auth/users/signup` answers like `email-code/start` and sends a sign-in code; the first verified code creates a self-service `registration_pending` account. A code sign-in confirms the email (`email_verified_at`); verification never blocks sign-in with a password, joining, app access or staff approval (16 October 2026, updated 31 October 2026). `ALLOW_PUBLIC_SIGNUP` defaults to true; setting it false closes code sign-up. The first verified code for an unverified self-registered account clears any password, authenticator, recovery codes, remembered devices, external identities and API keys, revokes its sessions and audits `pw_retired`; administrator-created and admin-activated accounts are not affected. Pending accounts cannot obtain sessions, use bearer-authenticated endpoints, or complete Google sign-in. Existing accounts default to approved when the migration is applied.

An administrator saves department/grade membership and issues the permanent staff credential, then calls `POST /api/v1/hr/setup/staff/{user_id}/approve-registration`. Approval requires active employment and a non-revoked credential, grants the existing `staff` role with self scope, and writes an audit entry. It does not infer management privileges from a grade. Missing employee number, employment type or start date does not block credential activation; `StaffCard.employment_ready` reports this separately from account approval and email verification. HR submission readiness rules still apply.

Password recovery uses a hashed, expiring, single-use challenge. Resetting or changing a password invalidates outstanding challenges and saved sessions. Old JWT-based reset links must be replaced by requesting a new link. New and changed passwords require 12–128 characters.

`POST /api/v1/auth/users/me/security/recovery-codes` needs "Confirm it's you" (403 `recent_sign_in_required`; a recent sign-in alone is not enough); a password and an authenticator or existing recovery code sent in the body are still checked. It returns eight new codes once, stores only their hashes and invalidates previous codes. Recovery codes can replace the authenticator code at password or Google sign-in and are consumed once. `/auth/users/me/security/2fa/disable` needs the same confirmation (a password and factor code sent are still checked) and clears recovery codes. These signed-in routes are rate limited per account (not per address) and answer 429 when exceeded: `2fa/setup` 5 a minute, `2fa/activate` 10, `2fa/disable` 5, `recovery-codes` 5 and `PATCH /auth/users/me/password` 5. Wrong proofs also lock per account with the sign-in thresholds (#1533): a wrong password on `2fa/disable` or `PATCH /auth/users/me/password` counts toward the sign-in lockout, and a wrong authenticator code on `2fa/activate` or `2fa/disable` counts toward its own lockout, which does not block password sign-in. While locked these routes answer 429 with `detail` "Account temporarily locked due to repeated failed logins", even for a correct proof. `DELETE /api/v1/auth/users/me` (delete your own account, anonymised per ADR-0058) needs a recent sign-in: the token's session must belong to the caller and its original sign-in (`signed_in_at`, else `created_at`; refreshes and app handoffs keep it) must be no more than 10 minutes old. Otherwise it answers 403 with `code: recent_sign_in_required` in the body next to `detail`; a token with no session id (`POST /auth/token`) is refused the same way. The superuser (403) and live-employment (403) refusals come first. The account app (account.barrels.gd) asks for a fresh sign-in by ending every session and starting sign-in again (`POST /auth/reauth`). **Add a first password (#3078).** `POST /api/v1/auth/users/me/password` (body `new_password`, optional `email_code`) gives a code-only account (`password_setup_pending`) its first password with no current password and no link email. It needs fresh proof: the session was opened by an emailed code (the `email_code_verified_at` stamp is copied unchanged to the app session at handoff) or the person confirmed their identity ("Confirm it's you", `identity_confirmed_at`), within `AUTH_STEP_UP_MAX_AGE_MINUTES` (default 10, the `step_up.is_fresh` rule); otherwise 403 with `code: password_proof_required`, and `email_code` (sent by `POST /api/v1/auth/users/me/password/code`, 400 when a password exists, 429 on the sign-in code cooldown and hourly cap) is the proof. An account with an authenticator also needs a session that passed it (403). 5 a minute per account (429); wrong codes count toward the sign-in lockout; an account with a password gets 400 (use `PATCH /auth/users/me/password`); the known-breach check applies. On success this session stays signed in, every other session ends, and the account is emailed the `PASSWORD_SET` notice. `DELETE /api/v1/auth/users/me/security/sessions/{session_id}` revokes only a session owned by the caller; foreign or missing sessions return 404. Already-issued bearer tokens retain their configured short lifetime.

Apply Alembic migrations through `c3d5e7f9a1b2` before deploying these account controls. Configure the email provider and Google OAuth callback for the target environment before advertising those flows; application code alone does not configure providers.

### HR creation responses

Creating a leave request, absentee report, daily status report, shift swap, or timesheet returns `201 Created` with its public response model, including when saving a draft. These routes do not advertise a separate untyped `200` response. Kubb generates the corresponding success types from this contract.

### Dependency readiness

`GET /api/v1/utils/ready/` retains its existing response contract but now requires the committed Alembic revision and readable auth/HR tables. Empty operational datasets are valid. Missing schemas, stale revisions and unavailable databases return 503. An enabled Turnstile switch (`TURNSTILE_ENABLED` or `EVENTS_TURNSTILE_ENABLED`) without `TURNSTILE_SECRET_KEY` also returns 503 before the database is asked, naming the setting and never a value (#2350). Liveness remains `/api/v1/utils/health-check/`.

### Private weather images

`GET /api/v1/wxwatch/images/{storage_path}` accepts an active browser session or bearer identity. It returns private/no-store local image bytes when `WXWATCH_LOCAL_IMAGES_DIR` is configured, or a 60-second signed object-storage redirect otherwise. Raster paths are validated (PNG, JPEG, GIF and WebP names only, checked in linear time); local paths and symlinks must remain inside the configured root. Missing files return 404, invalid paths 400, and missing storage configuration 503. At most 600 links a minute per account (429). Gaa-admin uses a same-origin `/_backend/wxwatch/` rewrite and disables image optimization so browser credentials reach FastAPI.

### Authored product grade policies

Under /api/v1/hr, GET /product-access/me returns the current user's allowed
product kinds. Holders of `wxproducts.access.manage` (superusers included) can GET /setup/product-access and PUT
/setup/product-access/{kind} with a grade_ids array (the PUT needs `wxproducts.access.manage`, an elevated global key a superuser holds and no default role does; a non-superuser holder needs an MFA session and a fresh step-up, #3424 B2). Unknown kinds and inactive
or non-GMS grades return 400; policy writes require `wxproducts.access.manage` and a recent step-up (superuser or non-superuser holder alike; a session of any other app is refused) (403 `step_up_required`; the console or GMS portal session, #4203). `POST /api/v1/auth/access-reviews/{id}` needs a real step-up on an admin console session when `decision` is `REVOKE` (a GMS portal session is refused whatever the role); `RETAIN` does not.
An empty policy permits only superusers. Policies use ingested employment grades,
are evaluated on each request and are audited. CAP permissions remain independent.
Since #3424 (B1) the grade policy decides which kinds a person may author and each action also needs its own global key, both required (a superuser holds every key): `POST /wxproducts/products` needs `wxproducts.products.draft`, `.publish` or `.withdraw` for the body's `action`, `POST /wxproducts/aviation/drafts` needs `.draft`, `POST /wxproducts/tropical-systems` needs `wxproducts.systems.create`, `POST /wxwatch/nhc/pulls` needs `nhc.pulls.create` and `POST /wxwatch/nhc/points` needs `nhc.points.sample` (403 without the key; reads and previews are unchanged; each route's OpenAPI description names its key). The keys sit in the default role `gms-forecast-author` (and `gms-lead`), which the migration assigned only to people who could author that day, so nobody gained or lost access.
See [GMS authored products](../operations/gms-products.md) for publication behavior.

## GMS onboarding reference data

`GET /api/v1/hr/setup/catalogue?department_id=<id>` previews missing ingested
GMS grades, safe-default approval policies and standard two-stage HR workflow
templates. `POST /api/v1/hr/setup/catalogue` accepts `{"department_id":"<id>"}`
and adds missing records atomically. Both endpoints require an active superuser.
Recognized existing department IDs are `gms` and `meteorological_department`;
identity is not inferred from editable names. Conflicting grade identities block
import with 409. Existing records, disabled grades, staff, role assignments and
operational data remain unchanged. Repeated imports are no-ops.

New HR/CAP submissions require their approval policy; missing policies return
409. Staff setup can save partial verified personnel details, but HR workflow
readiness still requires a staff credential and complete active employment.

## GAA governance

Authenticated `GET /api/v1/auth/access/me` returns effective role names, permission keys and the independent superuser flag. `GET /api/v1/hr/organisation` returns the source organisation catalogue without employee identities.

Governance endpoints, superuser-only unless a key is named: `GET`/`POST /api/v1/hr/setup/organisation` preview/apply an additive import; `GET /api/v1/hr/setup/workflows` and `PUT /api/v1/hr/setup/workflows/{template_id}` read/save future workflow configurations (they moved to the elevated global keys `hr.workflows.read` and `hr.workflows.manage`, #3424: a non-superuser holder needs an MFA session and sees or saves only the templates of organisations where they hold the key organisation-wide (ALL scope; employment, training or a scoped role does not count), 403 otherwise, and a named approver must have live employment or an active role assignment there (400); weakening approval rules still needs `hr.approval_policy.weaken` and a step-up); `GET /api/v1/auth/access-reviews` lists scoped and legacy grants plus review history and needs `auth.access_reviews.read` (elevated global key; a superuser holds it, no default role does; a non-superuser holder needs an MFA session; each read is audited as `people_read`, #3424 slice 3); `POST /api/v1/auth/access-reviews/{assignment_id}` records RETAIN or REVOKE with a reason and needs `auth.access_reviews.decide` (elevated global key; a superuser holds it, no default role does; a non-superuser holder needs an MFA session, #3424 B3). Self-review is forbidden. Workflow inbox items expose purpose, label, blocking status and step ID; action requests may identify the exact step so nonblocking recording remains addressable after final approval.

See the [GAA governance launch procedure](../operations/gaa-governance-launch.md) for scope semantics, source uncertainties and preservation guarantees.

### HR organisation ownership

`GET /api/v1/hr/organisations` lists the authenticated user's available organisation
contexts. `OrganisationPublic` includes the platform organisation's `slug` when
a platform row shares its ID. Employment, department, document and role-assignment
responses include `organisation_id`. Departments also expose their
organisation-scoped `code`.

`GET /api/v1/hr/me/organisations` lists the signed-in staff member's routable HR
organisations. Each entry has `id`, `slug`, `name` and effective `scope` (`SELF`,
`DEPARTMENT` or `ALL`). Live employment supplies `SELF`, and the broadest live
assignment in that organisation takes precedence. The list is based on the
caller's employment and assignments, including for superusers. It takes no
organisation input and omits employers whose platform slug is missing. Individual
HR operations continue to enforce their own permissions.

`GET /api/v1/hr/me/employment?organisation_id=<id>` returns the caller's own live
employment in that organisation: `status`, `position`, `department_id`, `department_name`,
`employment_type`, `start_date`, `end_date`, `leave_balances` (`leave_type`,
`balance_days`, for every type with a ledger entry) and `leave_note_required_types`
(the leave types that need a reason, so staff forms read the rule from the API, #3725). No permission key applies
because only the caller's record is read; there is no user parameter, and
superusers get no shortcut. Leave balances are held per person, not per
organisation. Each person has at most one employment record, so the balances
belong to this one. An unknown organisation, an organisation with no live
employment (ended or inactive employment is not live) and no employment at all
return the same 404.

`GET /api/v1/hr/me/work` (`hrGetMyWork`) returns a list of the caller's own live
employment as names: `organisation_id`, `organisation_name`, `department_name`,
`position`, `grade_label` and `supervisor_name` (null when the supervisor is not
active). It also accepts an account-app session, takes no user or organisation input,
and returns no dates, leave, pay or contact details. No live employment is an empty list.

Department lists, employee-document lists and document employee choices accept
`organisation_id`; document uploads accept it as a multipart field. Omitting it is
supported only when the caller's context is unique. Explicit inaccessible context
returns 403; ambiguous omitted context returns 400. Document detail, download,
metadata correction and archive validate the stored filing organisation.

Role assignment creation accepts an organisation ID or derives ownership from its
department/employment when unambiguous. Management and listing use active scoped
`user.roles.assign` grants (split from `user.manage`, #3424). `ALL` is organisation-wide; platform superusers remain global.
An assignment's organisation is immutable, department/org mismatches are rejected,
and explicit null scope returns 400. Employment derives organisation from its
department; transfers and supervisors across organisations are rejected.

`approval_authority` (the `can_approve_*` flags) was removed from `UserProfilePublic` and from the body of `PATCH /api/v1/hr/employment/{user_id}`, in #3257 (the table is dropped later) (deprecated in #3244; no approval ever read it).

Since #3424 (D3, D4) a department transfer on that route also needs `hr.employment.transfer` (at the destination too), a status change or end-date change needs `hr.employment.end`, and `PATCH /api/v1/hr/rosters/periods/{period_id}/publish` and `/close` need `roster.period.publish` and `roster.period.close` (a grid import with `publish: true` needs `roster.period.publish` before anything is written); each is held with the broad key by every default role and copied to existing roles by migration `hremploymentrostersplits20261217`.

`PATCH /api/v1/hr/employment/{user_id}` answers with the employment record (`EmploymentRecordPublic`), the same body as `GET` and `POST` on that path. Until 22 December 2026 it answered with `UserProfilePublic`; no client read it.

Since #3424 the lists every organisation shares have their own keys instead of `roster.manage`: `roster.shift_types.manage` for `POST /api/v1/hr/rosters/shifts` and `PATCH /api/v1/hr/rosters/shifts/{code}`, `roster.holidays.manage` for adding, loading and editing public holidays, and `roster.holidays.remove` for removing one. As before, only a role held without a scope counts (`global_permission_keys` in effective access). `GET /api/v1/hr/rosters/shifts?include_inactive=true` accepts `roster.manage` or `roster.shift_types.manage`. Migration `rostersharedkeys20270113` copies the three keys to every role holding `roster.manage`, with one `MIGRATION_GRANT` audit row per role and key, except `department-manager` and `department-assistant-manager`, which could never change these lists. A role given `roster.manage` after this release does not get them with it.

Since #3424 the clock point routes (`/api/v1/hr/attendance/clock-sites*`) also need `attendance.sites.manage` and the terminal routes (`/api/v1/hr/attendance/terminal-*`: device mappings, import, reprocess, punch list) also need `attendance.terminals.manage`, each in addition to `roster.manage` over the department. Every default role holding `roster.manage` holds both, and migration `attendancekeysplits20270103` copies them to existing roles with one `MIGRATION_GRANT` audit row per role and key.

`PATCH /api/v1/hr/employment/{user_id}` (a department transfer, any status change, or setting an end date on any day; a change that makes the record live again, by clearing or moving a past end date forward or setting status back to ACTIVE, is checked too when a console role would come back into effect (#3347); a status change checks organisation-wide roles too) and `POST /api/v1/hr/setup/staff/{user_id}/offboard` end the person's roles; a department transfer on `PATCH` also clears the employment's grade (a grade belongs to one department; `position` goes too when it is the old grade's label and the request names none), and the new grade is chosen in HR Setup, which needs `hr.employment.grade` as any other change of grade (#2274); when an ended role is a console role they answer 403 unless the session passed console step-up (no GMS portal exception), checked before any write (#3344). The same holds for `POST /api/v1/hr/org/staff` and `PUT /api/v1/hr/setup/staff/{user_id}` on a department transfer (#3307). Such a transfer ends every role assignment in the organisation except the person's own staff access and the member account (an older console role that is linked to the account itself stays); a change within the department ends none. A superuser who sends `role_ids` to `POST /api/v1/hr/org/staff` needs a fresh step-up on the console or GMS portal session, as on `POST /auth/role-assignments` (403 `step_up_required`, nothing saved); no roles or an empty list needs none. It takes an optional `expected_user_id` (#3295): the pending-registration form sends the person's id, and when the account found by email has a different id, or none exists, the request is refused with 409 before any write; without it the email lookup is unchanged.

### CAP hazard profiles

Authenticated `/api/v1/cap/hazard-profiles` provides version history (GET),
`/{key}/versions` creates an immutable DRAFT version (POST, optimistic
`base_version`), `/{profile_id}/approve` records independent approval (POST),
and `/{profile_id}/draft` starts an alert draft from an approved subtype/template
(POST). Reads require `cap.alert.read`; saves require `cap.library.manage` (default
roles `cap-admin` and `gms-lead`); approval requires `cap.library.approve` (split from
`cap.library.manage` + `cap.alert.approve`, #3424) and a different actor from the author;
draft creation requires `cap.alert.create`. Conflicting versions return 409.

Profiles contain subtypes, CAP category mappings, per-message-level assessment
rules, impacts, affected groups, responses, templates, authority names and intended
channels. A subtype may also carry the impact-based matrix content (see below).
Incomplete profiles are savable drafts but cannot be approved. Approved
versions remain immutable when a newer draft is created. The selected profile
version is recorded in the resulting alert's `GMS:hazard-profile` parameter.
Threshold evaluation and transport/channel enforcement are not performed here.
Creating a draft never publishes it; its assessment remains Unknown.

### Impact-based alert matrix (WMO-No. 1150)

The colour of a warning is read from a 4x4 grid of likelihood (Very low, Low,
Medium, High; about 10, 30, 60 and 80 per cent) against impact (Minimal, Minor,
Significant, Severe). The standard grid lives once in `src/utils/risk_matrix.py`; a hazard
profile may carry its own `matrix` (16 colours, which must never get milder as
likelihood or impact rises). A subtype that sets any of `impact_levels` (impacts
and thresholds per impact), `colour_responses` (what to do at each of the four
colours) or `cell_texts` (wording for one cell) must complete all four impact
levels and all four responses before approval; profiles without them are
unchanged. The library entry for an alert kind is the newest APPROVED profile
with key `ibf-<kind>` (for example `ibf-flood`).

- `GET /api/v1/cap/ibf/matrix?kind=` returns the grid, the percent bands and the
  meaning of each colour (Business as usual, Be aware, Be prepared, Take action);
  it carries `library_key` and `library_version` only when an approved entry set
  its own grid.
- `GET /api/v1/cap/ibf/suggest?kind=&likelihood=&impact=[&subtype=]` returns the
  colour, its meaning, the CAP severity and `awareness_level` value, and starting
  impacts, thresholds and response from the approved entry (a cell's own wording
  wins, then the impact level, then the colour's response). `available` is false
  when no approved entry exists; the colour is still suggested.
- Both need `cap.alert.read` or authority to author the kind (product access).

`POST /api/v1/cap/escalations` accepts an optional `override_reason`. When the saved
alert has a valid likelihood and impact, the colour must equal the matrix's
suggestion or `override_reason` (at least 10 characters) must explain why not (422
otherwise). The draft records `GMS:likelihood`, `GMS:impact`, `GMS:suggested-colour`,
`GMS:ibf-library` (`key:vN`, when an approved entry was used) and, on an override,
`GMS:override-reason`. CAP severity still follows the colour, so consumers that read
only severity see the same level.

### CAP escalation from a GMS alert (ADR-0051)

GMS alerts are green only. `POST /api/v1/cap/escalations` with `{product_id,
revision, awareness_level: yellow|orange|red}` creates a CAP draft pre-filled
from that saved alert revision (event, severity from the colour, certainty from
likelihood, onset and expiry in UTC, synopsis, impacts and response) with
`GMS:product` Warning, `awareness_level` and the three `GMS:source-bulletin-*`
parameters. It requires `cap.alert.escalate` (split from `cap.alert.create`, #3424) and product access to the alert's
kind, and only hazard alert kinds are accepted (422 otherwise; 404 for an
unknown revision). It is idempotent per product: when a draft, submitted,
approved or published (in force) CAP alert already links the product, it returns
200 with that alert and `created: false`; an expired or cancelled one does not
block, and a new draft returns 201. A published warning blocks a new raise until
it is expired or cancelled, even after its expires time, because expiry is
manual today. The draft areas are left empty and the wording needs GMS sign-off.
`GET /api/v1/cap/escalations?product_id=` (`cap.alert.read`) returns the open or
published linked alert, or nulls. The green alert is never changed or withdrawn
by either route; a forecaster withdraws it. Both databases are read or written
separately, with no shared transaction.

### Employee training history

- `GET /api/v1/hr/training-employees`: organisation-scoped, paginated employee search (`organisation_id`, `search`, `page`, `size`). Includes employees with accessible historical records after department transfers; masks a current department outside the viewer's scope.
- `GET /api/v1/hr/training-records`: paginated employee history (`organisation_id`, optional `user_id`, `include_archived`, `page`, `size`). Defaults to the current employee. Authorisation precedes counts and pagination; responses include `can_create` and per-record `can_manage`.
- `POST /api/v1/hr/training-records`: records course/provider text, training end date (`completed_on`), result (`completed`, `attended`, `failed`), optional certificate expiry and notes. Requires an active `hr.training.manage` organisation/department grant. Department is derived from employment, never accepted from the client. Future training end dates and expiry before successful completion are rejected.
- `POST /api/v1/hr/training-records/{record_id}/archive`: requires management of the filing department and a reason (5–500 characters). Retains the original row, actor and archive timestamp. Repeated archive calls preserve the first reason. Corrections are replacement records, not edits.

Employees read their own history. `hr.training.read.department` allows scoped department reads; `hr.training.manage` also permits reads. SELF grants do not become department access. Expired/revoked assignments confer no authority. HR administrators receive management in the default permission bundles; supervisors and management receive read access. Existing seeding applies these keys to role bundles without creating new scoped assignments.

Certificate files remain in Employee Documents; a record does not grant document access or certify operational competence.

- `GET /api/v1/hr/training-matrix`: people employed now against the training they need (`organisation_id`, optional `department_id`, `search`, `needs_action`, `own_only`, `page`, `size`). Rows cover the caller's training scope and always the caller; without a scope only the caller. `courses` are the columns; each person has one cell per course: `valid`, `ends_soon` (60 days or fewer), `ended`, `missing` or `not_needed`, with `ends_on` when it ends. `totals` cover the whole selection, not one page. `reminder_days` are the organisation's own, longest first.
- `GET /api/v1/hr/training-requirements`: requirements in force in the caller's scope, and `departments` (with the positions held there) the caller may set training for.
- `POST /api/v1/hr/training-requirements`: requires `hr.training_requirements.set` for the department (403 otherwise, also for an unknown one). Sending a course already required for the same department and position changes `valid_months` (1 to 120, or null).
- `DELETE /api/v1/hr/training-requirements/{requirement_id}`: requires `hr.training_requirements.remove`; ends the requirement and keeps the row. 404 outside the scope.

### HR lessons

One department has one course: numbered lessons and paths through them. A path is for everybody in the department or for chosen people. Levels are `seen`, `with_help`, `alone` and `can_teach`; the newest entry (by `taught_on`, then time of recording) that is not withdrawn counts. Separate from training records and required training.

- `GET /api/v1/hr/training-course` (`organisation_id`, optional `department_id`): lessons and paths for whoever works in the department or may read its training. `member_ids` and `people` are empty without `hr.training_course.set`. 403 for another department.
- `POST /api/v1/hr/training-lessons`, `PUT .../{lesson_id}` and `POST /api/v1/hr/training-paths`, `PUT .../{path_id}`: `hr.training_course.set`. PUT replaces the whole path, and of a lesson everything but its number and its text: a number never changes and an ended lesson keeps it (`next_number` of the course was never used). 400 for a lesson or person outside the department, 409 for a number or name in use. `link_url` and `recording_url` are https only; `has_text` says whether the lesson has a text.
- `GET /api/v1/hr/training-lessons/{lesson_id}` (`organisation_id`): one lesson with `body`, for whoever works in its department or may read its training; 404 otherwise, also when it belongs to another organisation.
- `PUT /api/v1/hr/training-lessons/{lesson_id}/text`: `hr.training_course.set`. Replaces `body` (at most 20,000 characters; empty clears it). Plain text with marks for headings, lists, bold and italics, never HTML.
- `POST /api/v1/hr/training-lessons/{lesson_id}/answers`: for people who work in the lesson's department (403 for other readers). Every question once, with `organisation_id` and the `questions_version` of the lesson that was read, else 409. Keeps how many were right and returns the answers; `GET` of the lesson gives the questions without them. Gives no level. `questions_changed` of a result says whether the questions, options or right answers are no longer the ones answered.
- `POST /api/v1/hr/training-course/load`: `hr.training_course.set`. Lessons matched by `number`, at most 200, with their questions; what is left out stays. `save` false (the default) only reports; `problems` not empty means that nothing was saved. The number of an ended lesson is a problem, and so is another title for a number unless `new_titles` is true.
- `DELETE /api/v1/hr/training-lessons/{lesson_id}` and `DELETE /api/v1/hr/training-paths/{path_id}`: `hr.training_course.remove`; ended, never deleted.
- `GET /api/v1/hr/training-progress` (`organisation_id`, optional `department_id`, `behind_only`, `own_only`, `page`, `size`): people who work in the department now, furthest behind first. `left` counts the lessons not yet `alone` or `can_teach`. Everything with training access, the lessons they can teach for a trainer, otherwise only the caller's row. `may_give` names the levels the caller may record. An explicitly requested department outside the caller’s scope returns 403.
- `GET /api/v1/hr/training-lesson-record` (`organisation_id`, optional `user_id`, left out the caller): everything recorded about one person's lessons, for an audit. Ended lessons, earlier levels and withdrawn entries (without the reason) are in it. For the person, and for `hr.training.read.department` or `hr.training.manage` in the lesson's department; `covers` names those departments, null means all. One 403 for a person outside the scope and one who does not exist. Somebody who works for another organisation now may still read their own. `can_open_record` in the progress list says who can be opened.
- `POST /api/v1/hr/training-levels`: `hr.training_levels.record` in the department, or an own level `can_teach` in this lesson while working there; never for oneself (403), and only with the `organisation_id` of the lesson. Only the key gives or replaces `can_teach` and names another `trained_by`. 422 before 1900-01-01. 400 for a future date or a day before the newest entry that counts. An entry about oneself cannot be withdrawn (404).
- `POST /api/v1/hr/training-levels/{entry_id}/withdraw`: `hr.training_levels.withdraw`, with `organisation_id` and a reason; the entry is kept.

### HR read and sign

A document has versions; each version has a file, a date to confirm by and an audience (`everyone`, or departments). The audience is compared with live employment on every read. A document outside the caller's reach answers 404.

- `GET /api/v1/hr/read-sign-documents`: newest version per document in the caller's scope with `needed` and `confirmed` counted in the departments where the caller holds `hr.read_sign.read` (null when it reaches none of them) (`organisation_id`, `include_withdrawn`, `page`, `size`). 403 without any of the four keys.
- `POST /api/v1/hr/read-sign-documents` (multipart: `file`, `organisation_id`, `title`, `due_on`, `everyone`, repeated `department_ids`, `change_note`) and `POST .../{document_id}/versions` (the same without organisation and title): require `hr.read_sign.publish` for every department asked, organisation-wide for everyone, and for a new version also for the audience it had. PDF or picture, 25 MB. The audience is told at once. 400 for a rejected file, a past date, no audience, or everyone together with departments; 409 when withdrawn; 503 without storage.
- `GET .../{document_id}`: that document as the list shows it, for a holder of any of the four keys whose scope it reaches; the counts are null without `hr.read_sign.read`.
- `POST .../{document_id}/withdraw`: `hr.read_sign.withdraw`; confirmations stay.
- `GET .../{document_id}/readers`: `hr.read_sign.read`; who opened and confirmed the newest version (`waiting_only`).
- `GET .../{document_id}/confirmations`: `hr.read_sign.read`; name, time and department at that time for the newest version or `version_number`, also of people who moved or left, with `user_id` and `account_name` (the name on the account now, null when it has none) and, for each version, the count and `file_sha256`. Only confirmations given in the caller's departments.
- `POST .../{document_id}/reminders`: `hr.read_sign.remind`; tells the people in the caller's scope who have not confirmed, each at most once in 20 hours for one version. Answers `waiting` and `reminded`.
- `GET .../{document_id}/download`: 307 to a short-lived link for the people above; audited, and not counted as opening it to confirm.
- `GET /api/v1/hr/me/read-sign`, `GET /api/v1/hr/me/read-sign/{version_id}/download` (307; records the first opening) and `POST /api/v1/hr/me/read-sign/{version_id}/confirm`: the caller's own documents. Confirm records the account name and the time, is idempotent, and answers 409 when the document was not opened, has a newer version, or the account has no name.

### HR saved signatures and signed submissions

Authenticated `GET/PUT/DELETE /api/v1/hr/signature/me` reads, replaces or deletes
only the caller's reusable PNG signature. PNGs are decoded, size/dimension limited,
checked for blank content, and re-encoded before private database storage.

The six HR form create/submit contracts accept optional `signature_version` as
explicit consent to apply that version of the caller's saved signature. Draft
saves never sign. Stale/deleted versions fail the submission transaction. Omission
preserves legacy unsigned API submissions; gaa-admin requires a signature for its
Sign & submit action. Proxy submitters sign as themselves, never as the employee.

`GET /api/v1/hr/signed-documents/me` lists the caller's signed/subject records.
`GET /api/v1/hr/signed-documents/{id}/pdf` returns the original PDF to the subject,
the signer (of a copy about somebody else only while they work for that organisation,
as in the list), or an HR document reader scoped over the subject and organisation.
Authorized HR form responses include `signed_document_id` when a signed copy exists.
PDF download names are human and dated in Grenada time, never UUIDs (headers only;
routes are unchanged), e.g. `GMS Morning Forecast 2026-10-23 0700 (rev 3).pdf` or
`Leave Application - <signer> - 2026-10-23.pdf`. Every PDF response sends an ASCII
`filename` plus `filename*=UTF-8''...` (RFC 6266) from `src/utils/filenames.py`; the
signer's name appears only on signed documents, where it is already printed.
The five HR preview routes document these headers in `openapi.json`; every server-rendered PDF (HR, billing, wxproducts) is built by `pdf_response` in
`src/utils/pdf_response.py`: private, no-store caching, `nosniff` and the RFC 6266 name;
a guard test rejects hand-built PDF responses. All signature responses use private,
no-store caching. Signed PDFs, signer
identity, signature version, timestamp, canonical form snapshot and SHA-256 are
committed with submission and remain unchanged when the saved signature changes.

Signed PDFs are server-rendered submission records, including stored form fields
and timesheet/status entries; they do not depend on browser print settings or
editable display-only fields. `POST /api/v1/hr/leave-requests/preview-pdf`
accepts `LeaveRequestCreate`, requires `leave.request.create.self` and an employment
department matching the request, and returns an inline `application/pdf` with
private, no-store caching. It saves neither a request nor a signature. The leave
editor uses this Python renderer for its draft preview and retrieves the immutable
signed PDF after submission. The rendered leave sheet resolves employee, supervisor
and department names from HR records and shows dates in America/Grenada.

`POST /api/v1/hr/absentee-reports/preview-pdf` similarly accepts
`AbsenteeReportCreate`, checks `absentee.report.create` subject scope and the
subject's employment department, and returns a private, no-store Python PDF
without saving a report or signature. Both forms download the Python PDF rather
than printing the editor. Absentee submission snapshots distinguish the absent
employee from the reporter/signature owner. Drafts can save incomplete reason
notes; creation as submitted and later submission enforce the required reasons.
Times must be a valid paired local HH:MM interval within the expected shift, or
both blank for a full shift; overnight times remain on the shift-start report date.
The expected work shift is inferred from a unique published/closed roster
assignment when omitted. Reporter-owned proxy drafts are included in the default
list, alongside reports about the caller; department lists require scoped access.
Other HR forms still use their existing unsigned paper previews. Signing a
submission does not apply signatures for approvers; submission PDFs retain the
approval state at submission, while later decisions live in the workflow.

## WxWatch gallery reads

`GET /api/v1/wxwatch/metadata?day=YYYY-MM-DD` accepts the existing bearer token or session cookie and returns `{groups: [{productKey, name, synopticImages}]}`. Each group contains all eight UTC three-hour slots, with null for missing images. Selection floors observations into their three-hour bucket; GOES-19 uses the closest observation to the bucket start, other sources use the latest fetch. Date bounds are inclusive midnight to exclusive next midnight. Responses are private/no-store; missing database configuration returns 503. Raw collector metadata is not exposed.

`GET /api/v1/wxwatch/public/latest?product=` (added 18 Oct 2026) is anonymous and returns `{images: [...]}`: the newest ingested picture per product (optional `product` filter), at most 20, of which each source keeps up to two places, each with `id`, `product`, `title`, `observed_at`, `image_url`, `media_type`, size, `source` and `attribution`. Only `goes19` (NOAA/NESDIS, public domain) and `ecmwf_charts` (ECMWF model maps, CC BY 4.0, added 23 Dec 2026) rows are exposed; no storage paths. For a model map `observed_at` is the time it is valid for. An empty list means nothing has been ingested. `Cache-Control: public, max-age=60, stale-while-revalidate=60, stale-if-error=86400` (images: `public, max-age=60, stale-if-error=86400`; Cloudflare keeps either for a minute, owner decision 2026-11-15); a missing database is 503. `GET /api/v1/wxwatch/public/images/{image_id}` serves that image from the local archive or as a 60-second signed redirect (404 for unknown ids and other sources). The GMS site proxies images at `/api/satellite/{id}`.

For maps of the same product and valid time, the latest model start time wins. A map with no start time sorts after maps with one. The highest image ID breaks any remaining tie.

`GET /api/v1/wxwatch/ready` is an anonymous availability check returning 204 or 503 without image data. FastAPI uses its own `WXWATCH_DATABASE_URL`. Gaa-admin no longer connects directly to this database. FastAPI owns archive writes and migrations through `src/wxwatch/alembic.ini`. Legacy Drizzle history is verified before adoption. The collector has no SQL writer. Existing three-hour selection is retained for compatibility; product identities are source-qualified and each image reports timestamp provenance. Legacy records are explicitly `legacy_unknown`.

### WxWatch collector API

`POST /api/v1/wxwatch/runs`, `POST /api/v1/wxwatch/ingest`, and `POST /api/v1/wxwatch/runs/{id}/finish` require a worker bearer secret matching `WXWATCH_INGEST_TOKEN` (minimum 32 characters). Browser sessions do not authorize ingestion. Run creation returns an expiring source lease; overlap returns 409. Ingestion requires an active lease, validates paths/source and metadata, serializes duplicate URL/checksum checks transactionally, and returns `{id, created}`. Run completion records finished/failed. No automatic deletion policy is enabled.

The source `model_monitoring` is a one-off import of pictures from old monitoring
sheets, not a collector. Its only time basis is `sheet_date` (the date of the sheet,
never an observation time), which no other source may use. The authenticated
archive filters by it; the daily gallery metadata leaves those pictures out.

### WxWatch image viewer evidence

The authenticated WxWatch gallery metadata includes nullable catalogue evidence:
`archiveObservedAt`, `archiveNominalTime`, `firstRetrievedAt`,
`latestRetrievedAt`, `verificationStatus`, `verifiedSha256`, `verifiedByteSize`,
and `replicaState`. Latest retrieval is computed for the exact edition, not the
whole product. Legacy records without catalogue entries retain null evidence.
SHA-256 and size describe the catalogued asset; they do not assert that a file
has been rechecked during the metadata request. Replica state is the last
recorded check of the local file at the gallery's path. The viewer labels
estimated times separately and presents all timestamps explicitly in UTC.

### WxWatch archive browsing

Authenticated `GET /api/v1/wxwatch/archive` lists catalogue editions with
`source` (exact collector key), `product` (literal case-insensitive title/key
substring), inclusive UTC calendar dates `start`/`end`, `unknown_time`, `offset`
(default 0, maximum 100000) and `limit` (default 30, maximum 100). Dates filter
nominal product time, never receipt time. Unknown-time-only queries reject date
bounds. Ordering is nominal time descending, unknown times last, UUID as tie
breaker. Offset pagination may shift while new editions arrive; it is not a
snapshot export. Responses contain `items`, `offset`, and `has_more`.

Authenticated `GET /api/v1/wxwatch/archive/{edition_id}/retrievals` uses the same
pagination bounds, orders by retrieval time then UUID descending, and returns
404 for an absent edition. Empty history means no recorded retrieval events,
not that the edition was never downloaded. Both endpoints are private/no-store.

The staff page `/wxwatch/archive` presents these records and supports selecting
two editions for visual comparison. Existing image delivery still authorizes
requests; storage failures retain metadata and display an unavailable image.
No numerical comparison, spatial co-registration, correction equivalence or
historical retrieval reconstruction is implied. Legacy catalogue links remain
the compatibility path to assets during this pilot.

### NHC guidance in gaa-admin

`/wxproducts/nhc` is the primary NHC guidance surface. The existing authoring
workflow remains at `/wxproducts/nhc?view=editor`; unavailable archive data does
not prevent opening that editor. Guidance always filters the catalogue to
`source=nhc`. Shared archive navigation and comparisons also support NHC text.

Archive edition metadata now includes optional `issued_at`, `storm_id`,
`bulletin_code` and `has_bulletin`. Full bulletin bodies are excluded from lists.
Authenticated `GET /api/v1/wxwatch/archive/{edition_id}/bulletin` returns
`edition_id` and plain `text`, with private/no-store caching and 404 when no
bulletin exists. The browser loads text on demand through the existing session
proxy and renders it as escaped text, including in comparison panels.

Edition retrieval history now combines image retrievals with edition-linked
NHC import events. `event_kind` distinguishes downloaded and checked-unchanged;
`checked_at` is separate from `retrieved_at`. `is_imported` distinguishes import
time (in `recorded_at`) from an original API-recorded retrieval. Events are
ordered by check time where present, otherwise retrieval time. Failed NHC
attempts without an edition link remain in the database and are not attributed
to a specific bulletin by this reader. Raw importer metadata is not exposed.
No original file is served through the image route for NHC text editions.

### WxWatch asset delivery and processing lineage

`GET /api/v1/wxwatch/archive/{edition_id}/assets` lists the edition's asset IDs,
roles, hashes, sizes and registered media types for authenticated staff.
`GET /api/v1/wxwatch/assets/{asset_id}` delivers a registered asset independently
of its storage filename. Both use the existing browser/session authentication.
Unknown IDs return 404; assets without an available, verified local replica
return 503. Locations and credentials are never returned.

The API copies the selected local file into a temporary snapshot and checks its
SHA-256 and size before responding. Validated PNG/JPEG/GIF/WebP images render
inline; other bytes download as `application/octet-stream` with `nosniff` and a
sandbox policy. This adds disk I/O and temporary storage proportional to the
asset size, but prevents an altered file from being served under a verified ID.
Responses are private and not cached. Existing image-path URLs remain supported.

`WXWATCH_LOCAL_ASSET_ROOTS` is a server-only JSON object mapping registered
backend keys to absolute directories visible inside the API runtime, for example
`{"nhc-local":"/app/nhc-archive"}`. The directory must be visible inside the API container; local Compose supplies
the `nhc-local` read-only mount described below. `WXWATCH_LOCAL_IMAGES_DIR` continues to
supply `local-primary`. Unconfigured backends are skipped. Cloud replication and
cloud delivery through asset IDs remain future work.

`POST /api/v1/wxwatch/derivations` uses the existing collector bearer credential.
It accepts `input_asset_ids` (1–100 unique UUIDs, unordered), `output_asset_id`,
`processor`, `processor_version`, `options` (JSON object, at most 16 KiB), and an
optional timezone-aware `generated_at`. Assets must already have verified
replicas; this endpoint neither uploads nor processes bytes. Each output is
identified by its registered content hash. Inputs cannot include the output,
and registrations cannot introduce lineage cycles.

Identical input/output IDs, processor/version and canonical options return the
same derivation ID. Different versions/options create different records.
Conflicting generation evidence returns 409; unknown/unverified assets return
422. `recorded_at` is assigned by the database and never substituted for unknown
`generated_at`. Registration does not create a meteorological edition. Existing
NHC decoded outputs are not automatically backfilled into these records.

### NHC raster imagery

The manual NHC importer now accepts `kind=image` records alongside its existing
text/bulletin/outlook records. It checks original SHA-256 and size, the decoded
record's source hash and image reference, and the actual raster format before
registering the original asset. Image dimensions, frame count and MIME type come
from the bytes rather than the remote HTTP content type. The current per-file
limit is 10 MiB; larger artifacts require a separate streaming-import extension.

`ArchiveEdition.image_asset_id` is nullable and identifies an NHC original raster
for authenticated delivery through `/api/v1/wxwatch/assets/{asset_id}`. It does
not expose filesystem paths. GMS Admin's existing NHC Products archive renders
these assets and offers a full-size link; legacy WxWatch image paths still work.
No derived image is created by this import, so no derivation record is invented.

Image issue time comes only from the manifest's explicit `issued_at`. If absent,
issue and nominal time remain unknown. HTTP 304 records preserve the earlier
retrieval time and record a separate check event. Reimporting the same manifest
is idempotent. Failed image records create failed events without new editions.

Local Docker Compose now mounts `data/gms-ingest/nhc` at `/app/nhc-archive`
read-only and configures the `nhc-local` backend. Recreate the API container to
apply the mount. This local setup does not configure production or cloud storage.

From `apps/api/fastapi` on the host, apply the local runtime configuration:

```bash
docker compose -p grenmet-api --env-file .env.local up -d --no-deps api
```

Preview the existing run before applying it:

```bash
docker compose -p grenmet-api --env-file .env.local exec api \
  uv run --frozen --package fast-back python scripts/import_nhc_archive.py \
  --root /app/nhc-archive \
  --manifest runs/20260905T123318776004Z-313e70ba/manifest.json
```

Repeat that import command with `--apply` to register the eligible records.
No additional Alembic migration beyond `wxwatch_0006` is required for this slice.

### Public sector outlook

`GET /api/v1/wxproducts/public/sector-outlook?days=7` (1 to 14) is an anonymous,
`no-store` endpoint for the weather site's Plan your week. It returns the GMS
alerts (hazard bulletins, always green) and CAP warnings in force from the start
of today (Grenada) for `days` days: `{as_of, window_start, window_end, complete,
items[]}`. Each item has `source` (`CAP` or `Bulletin`), `title`, `product`,
`colour`, `likelihood`, `impact`, `impacts`, `response`, `valid_from`, `valid_to`,
`reference`, `identifier` (a warning's CAP identifier) or `product_id` (a
bulletin), `sectors`, `affects_everyone` and `notice_type` (a bulletin's stored
notice type, `Information`, `Advisory` or `All clear`; null for CAP warnings and
for values the bulletin form no longer offers). Sectors are the keys in
`src/sectors.py` (tourism, marine, aviation, agriculture, health,
roads-transport), set on a CAP warning in its `GMS:sectors` info parameter and on
a bulletin in its `sectors` value (comma-separated; unknown names are rejected).
An item with no sectors has `affects_everyone: true`. A Green `All clear` bulletin
is information, not an alert in effect: the weather site lists it as information
and never counts it. `complete` is false when
CAP or the bulletin store could not be read; callers must not show an all-clear
then. Bulletins appear only while published and in force, so a bulletin with a
future start is not listed.

### Public forecast selection

`GET /api/v1/wxproducts/public/forecast` is an anonymous, `no-store` endpoint.
FastAPI selects five periods using one server-clock instant (`as_of`). It reads
only published snapshots from the separate wxproducts database. An unavailable
store returns 503; an available store without a current publication returns five
periods with null sources and no invented forecast values. Each period also carries
`conditions`: display-ready tiles (`icon` lucide name, `value`, `label`) built by
`src/product_presentation.py`, the same text the PDF sheet prints (public units
first, WMO units in brackets). weather.gd renders them; older products fall back
to `details`.
Since 28 Oct 2026 a tile that measures something also carries `quantity`
(`temperature`, `speed` or `height`) with `low` and optional `high` in WMO units
(°C, knots, metres), and its `label` has no unit text, so the site can show the
visitor's metric or imperial choice; `value` stays the text in public units for
the PDF and older clients.

`GET /api/v1/eregister/public/current` observation adds `visibility_km`, `wind_gust_kt`,
`wind_gust_mph`, `max_temperature_c`, `min_temperature_c` and `cloud_base_min_m` /
`cloud_base_max_m` (the cloud-base band from the register's height code), all
null when the register did not record them.

The forecast-day boundary is 07:00 America/Grenada. Morning, midday and evening
issues become eligible at 07:00, 12:00 and 18:00 respectively, subject to their
publication timestamps. A late replacement leaves the previous eligible issue
in place until expiry. At 07:00 the following day, yesterday's current-period
forecast is no longer selected. Evening outlook periods remain eligible for
their corresponding future dates. Selection is ordered by issue time,
publication time, revision, and product ID for deterministic ties.

Each period includes its date, UTC `valid_from`/`valid_to`, numeric high/low,
a limited dictionary of display details, and a nullable source containing product
ID, revision, kind, issue time and publication time. Null source means awaiting
publication; its times describe the expected forecast slot, not issued evidence.
The separately selected midday temperature carries `time_basis=product_issue`:
its source issue timestamp must not be represented as a measured observation time.

`today_issues` lists every current issue for the base date (newest revision per
kind, oldest issue first); its last entry is `periods[0]`. weather.gd offers the
earlier issues as Morning / Midday / Evening tabs beside the newest.

### Raw station readings

`POST /api/v1/eregister/public/station-readings/{binding_id}` requires
`Authorization: Bearer bdt_…` from a device paired for `station_readings`.
Use the exact binding from pairing. Two organisations may use the same one: their
readings are kept apart. Send 1 to 500 readings in at most 256 KiB of JSON.

```json
{"readings":[{"observed_at":"2026-12-23T09:00:00Z","tag":"TEMP_1","value":"007.50","status":["OK"],"raw":"TEMP_1 007.50"}]}
```

All fields are required. Extra fields are refused. Use a timestamp from 90 days
before receipt through 10 minutes ahead, written as `YYYY-MM-DDTHH:MM:SS`, optionally
a dot and one to six decimals, then `Z` or an offset such as `-04:00` (hours to 23,
minutes to 59). Any other form gives 422. The generated client's own check accepts only
`Z`. Tags contain 1 to 16
uppercase ASCII letters, digits or underscores. Send value and raw line as
text (up to 256 and 2048 characters respectively) and status as an ordered
list of at most 32 strings of up to 64 characters, possibly empty. Text cannot
contain a null character.

The 422 body lists validation errors with `type`, `loc` and `msg`. Timestamp
window errors have a stable `type` and a `loc` of
`["body", "readings", index, "observed_at"]`, with a zero-based index.
`reading_too_early` means more than 10 minutes ahead of the server clock.
`reading_too_old` means more than 90 days old.

| Response | Sender action |
| --- | --- |
| 200 | Accept the receipt only when the three counts add up to the batch size. |
| 422 with `reading_too_early` | Keep the indicated reading queued for a later retry. Retry any remaining readings separately. |
| 422 with `reading_too_old` | The API never takes it. Keep it out of later batches and in the archive, and retry any remaining readings separately. |
| 413, other 422 | Content error. Halve the batch and retry each half. Set aside a single failing reading. Size or count over the limit gives 413. Invalid JSON, an empty list or an invalid reading gives 422. |
| 401 | Stop and keep the queue until paired again. The token is missing, invalid, unknown, expired or revoked. User sessions, API keys and other schemes also fail. |
| 403 | Keep the queue. Check device purpose, organisation suspension and whether the station is out of use in the station register. |
| 404 | Keep the queue. Check the binding and `ORG_PUSH_AGENTS_ENABLED`. A wrong binding reveals nothing about the station. |
| 429 | Wait for `Retry-After` seconds. Uploads allow 30 per minute per device and share the 120 per minute address limit with heartbeats. A device may also store 32 MiB in a UTC day, about 150,000 usual readings; the batch that reaches it is stored whole, and `Retry-After` then points to the next UTC day. Duplicates and conflicts store nothing and use none of it. |
| 400, 408, 503, other server errors or lost reply | Back off and retry the unchanged batch. 400 and 408 come from the way there, not from the content. Database outages give 503. |

The receipt gives UTC `received_at` and integer counts `stored`, `duplicates`
and `conflicts`. The first reading for an organisation, binding, instant and tag stays
stored, whichever of its devices sent it.
An exact match of value, ordered status words and raw line counts as a duplicate.
Any difference counts as a conflict. This also applies within a batch, in input
order. The API logs one line per batch with the number of conflicts, the device id and
the tag and time of the first, without the value.

### Public current conditions

`GET /api/v1/eregister/public/current` is anonymous and `no-store`. It returns the
newest SYNOP for MBIA (station 78958) that is accepted (an hour the hourly-sheet
importer made stays public as a draft; a correction that is not accepted yet leaves
the approved version public; a keyed draft is never public) and is not timed more
than 15 minutes ahead and not older than 7 days,
decoded into public units: temperature/dew point (°C), relative humidity (the
saved percentage when valid, otherwise from the dew-point group), wind (compass, kt, mph; `wind_calm`), MSL pressure (hPa) with 3-hour trend,
precipitation with its period (trace flagged), 24-hour rainfall, plain-English
present weather and cloud cover. The day's highest is null until the 14:00 reading in
Grenada and its lowest until the 08:00 one: the groups of the earlier main hours repeat
yesterday's. `max_temperature_due_at` and `min_temperature_due_at` hold that time while it
is still to come. After that the highest is the highest of the maxima read since and of
the day's air temperatures, and the lowest likewise, so the highest never falls during
the day and is never below `temperature_c`; `max_temperature_provisional` and
`min_temperature_provisional` are true when the hour a value comes from is not accepted
yet, whatever `status` says. `status` is `accepted` for an approved hour,
`provisional` only for an imported hour not yet accepted, and `historical` for an
imported archive record; weather.gd labels it so. Staff fields
(actor, QC notes, raw TAC, WIS2 data) never leave `src/eregister/public.py`. No
reading returns `{"observation": null}`; an unavailable register returns 503.

### Public month summary

`GET /api/v1/eregister/public/climate-indices?year=YYYY` is anonymous (public zone,
ADR-0025; the same station 78958 data as `/public/month-summary`), rate limited
(60/minute per IP) and cached (`public, max-age=900, stale-while-revalidate=3600`;
503 is `no-store`). `year` is required (1900 to 2100). It returns the core ETCCDI
indices for the year and each month: TXx and TNn (highest section 3 Tx, lowest Tn;
spot air temperatures are not used), Rx1day (highest 24 h rainfall), R10mm (days of
10 mm or more), CDD and CWD (longest runs under and from 1 mm; a day with no total
or a calendar gap ends a run; the annual value counts the runs ending in the year, so one may start the year before, and a month looks only inside itself), R20mm (days of 20 mm or more), PRCPTOT (rain total on
wet days, 1 mm or more), SDII (PRCPTOT over the number of wet days; `null` with none),
Rx5day (highest total over 5-day windows ENDING in the period, ETCCDI RR_kj: a window
ending on days 1 to 4 counts for that month and may start in the previous month or
year, so the annual value is the highest monthly value; a window with a missing day has
no total and the largest complete window is published), TXge30 and TXge35 (days with Tx of 30
and 35 degC or more) and TMm (mean of (Tx + Tn) / 2 on days with both), with the date of each extreme and the days reported
(`tx_days`, `tn_days`, `rain_days_reported`) as coverage. Days are UTC dates; a figure
nothing reported is `null`, never 0. The ETCCDI missing-data rule applies to all
thirteen indices: a month is `null` when more than 3 days of the variable it needs are
missing (precipitation indices on `rain_days_reported`, TXx/TXge30/TXge35 on `tx_days`,
TNn on `tn_days`, TMm on `tmm_days`, days with both), a year when more than 15 days
are missing or any month is missing for that variable; `expected_days` is the length of
the period and `incomplete` lists the variables withheld (`rain`, `tx`, `tn`, `tm`).
The current, unfinished year therefore reads incomplete, not low. This changed the
first six indices too (TXx, TNn, Rx1day, R10mm, CDD, CWD): a sparse month or year that
used to publish a value now returns `null` with the variable in `incomplete`.
`provisional` is true while a contributing
imported hour is not yet `accepted`; for a dry or wet spell across New Year that includes
its days outside the year and the day before or after that ends it. A keyed draft and a
correction not yet accepted do not count (#3041); `climate` is `null` with no readings for the
year. `years` (added for the yearly chart) lists every year with readings, oldest
first, as `{year, annual, provisional, to_date}` under the same rules, whichever
`year` was asked for; `to_date` (also on `climate`) is true until the year is over.
`years` is `null` when it cannot be calculated within the wait (2.5 s; a failure is
remembered for 15 s), and the answer is then cached `public, max-age=15`. The API
skips a reading it can't parse. The API caches the yearly values for up to 15 minutes, so `years` can lag
a newly accepted or corrected reading by that long (plus the page's own cache).
Readings dated before 1900 are not read. No 1991-2020 baseline or percentile indices yet (#992).

`GET /api/v1/eregister/public/month-summary[?month=YYYY-MM]` is anonymous, rate
limited (60/minute per IP) and cached (`public, max-age=300,
stale-while-revalidate=600`; 503 is `no-store`). It aggregates, in SQL, the same
MBIA SYNOPs that `/public/current` may show (accepted, plus imported hours not yet accepted, and archive hours) for one UTC month, with no 7-day limit
(default: the current month to date; future months are empty). Rainfall is the sum
of one daily total per UTC date, taken from the 24-hour rainfall group (RRR, trace
990 counts as 0 mm); a rain day is a daily total of at least 0.2 mm (WMO-No. 100,
`rain_day_threshold_mm`). Temperature extremes are the highest/lowest of the
section 3 maximum/minimum groups and the hourly air temperatures (coded, `0324`, or
decimal), with the time of each; a maximum from before 14:00 or a minimum from before
08:00 on the 1st is the day before's and does not count. `provisional` is true while an imported hour in the month is not `accepted`.
Climpact figures (owner, 1 Nov 2026) come from the same daily totals:
`heavy_rain_days` counts totals of at least 10 mm (R10mm,
`heavy_rain_threshold_mm`); `longest_dry_spell_days` with its
`longest_dry_spell_start`/`_end` dates and `current_dry_spell_days` count
consecutive reported days under 1 mm (CDD, `dry_day_threshold_mm`), a day with no
total breaking a run, and the current spell ending at the latest reported day (0
when it was wet, `null` when that total is more than a day older than the period's
last day). Wind is decoded per reading like `/public/current`:
`mean_wind_kt` averages reported speeds with calm as 0 kn,
`prevailing_wind_direction` is the most frequent 8-point direction of non-calm
readings, and `max_gust_kt`/`max_gust_at` give the strongest gust. All are
additive and `null` when not reported.
`rain_report_days` out of `days_elapsed` shows completeness. No readings returns
`{"summary": null}`; unreported figures are `null`, never zero.

GMS now fetches this endpoint directly from the existing FastAPI origin
`AUTH_API_URL` and prefix `AUTH_API_V1_STR`, without cookies. Its published-product
pages use `/wxproducts/public/products` at the same origin and generated Kubb
validators. GMS never calls GMS Admin; the old `WXPRODUCTS_API_URL` proxy
origin has been removed. The GMS Admin public-products compatibility route remains
available to other callers.

The website formats labels, icons and units; it no longer selects forecast
revisions or applies expiry rules. During an unreachable/malformed API response,
its navigation uses empty calendar-day placeholders labelled unavailable, never
sample forecast data. No database migration is required.

The GAA forecast editor can append selected headline, description, or instruction
text from `/api/cap/latest-active` to its summary or an evening day’s weather.
The existing authenticated proxy forwards this request to the shared FastAPI
origin. The picker displays CAP status, area, and validity; the active feed may
include test/exercise bulletins. Staff must check applicability. It refreshes the
feed before insertion (the backend feed has a 30-second cache), preserves source
identifier/sender/sent in the copied text, and invalidates the forecast preview.
This is an editable snapshot, not an automatically synchronized CAP reference.
Normal draft saving and publication review still apply. No schema migration.

### Aviation working drafts

FastAPI owns aviation draft persistence in the separate wxproducts database.
`GET /api/v1/wxproducts/aviation/drafts?kind=METAR&station=TGPY` returns up to 50
latest drafts for the exact station/type; kinds are METAR, SPECI and TAF.
`POST` to the same path saves `{id, expected_revision, kind, station, message,
observed_at?, issued_at?, valid_from?, valid_to?}`. A new UUID starts at expected
revision zero. Existing identity (station/type) cannot change. Competing saves
return 409; draft and revision snapshot commit together.
`GET /api/v1/wxproducts/aviation/drafts/{id}/history` returns up to 100 latest
revision snapshots with author identity and recorded time.

`POST /api/v1/wxproducts/aviation/drafts/validate` takes the same fields without
`id`/`expected_revision` and returns `{valid, issues[]}`; each issue has
`severity` (`error` for a code violation, `warning` for reporting practice),
`code`, the offending `group` (or null), a `message` and the `rule` source
(WMO-No. 306 FM 15/16/51, ICAO Annex 3). Findings are advisory: saving a draft
is never blocked, and nothing is saved or transmitted by the check. The
optional `previous_message` (the preceding METAR/SPECI, validate only) lets a
SPECI be compared with the Annex 3 App. 3 2.3 criteria (`speci_no_change`
warning); TAF change groups are checked against App. 5 1.3 (`taf_change_criteria`
warning). Rules and gaps: `docs/operations/eregister-wmo-conformance.md`.

All four routes require the separate `aviation` product-access policy, using
the existing configurable GMS-grade controls (manager, assistant manager and
senior technician defaults). Browser mutations use the existing session/CSRF
flow. Responses are no-store; no aviation draft is included in public products.

Time fields require explicit offsets and normalize to UTC. Unknown times remain
null; validity bounds must be paired and ordered. They are staff-supplied draft
metadata, not decoded or independently verified times. `updated_at` and history
`recorded_at` are backend save times. Exact message text is retained. This does
not implement full WMO/ICAO message validation, issuance, or transmission.

GAA's aviation page can import a browser draft as a new unsaved draft. It retains
the local original and asks staff to check time metadata before saving. Apply
wxproducts Alembic revision `wxproducts_0002` before using API draft storage:

```bash
docker compose -p grenmet-api \
  --env-file apps/api/fastapi/.env.local \
  -f apps/api/fastapi/docker-compose.yml exec api \
  uv run --frozen --package fast-back alembic \
  -c src/wxproducts/alembic.ini upgrade head
```

### Public CAP warning selection

`GET /api/cap/warnings` returns `{as_of, activeCount, groups, later}` for GMS. FastAPI
owns eligibility, selection of the information block, hazard grouping and
severity ordering. It selects Public-scope, PUBLISHED Alert/Update records
whose sent time is not in the future. Information blocks must be effective
and not expired at the selection clock; an onset in the future does not hide
an already-effective warning. An active English block
is preferred, then the most severe one, then sequence/ID order, with one displayed
warning per alert. An All Clear block for one area comes after the blocks that still
warn; an All Clear is no warning, so it is in neither list. What starts later is not in
`groups` and not in `activeCount`: `later` names it from its publication, with `starts`
and its hazard `group`, the next one to start first, so a reader without that field
never shows it as in effect. A warning is in both lists when one part is in effect and
another starts later. Of several parts to come the first to start is named, and the most
severe of those that start together. In the GeoJSON every area carries the text and severity of its own block; blocks
that are over or still to start, and areas with only an All Clear, are left out. Texts
that are read once (email, browser alerts, the newsletter, the saved copy, the advisory
snapshot, the CAP integration events) take the strongest block that is not over, also
before its start, and give that start (`src/cap/leading.py`). `expired_at` of a warning that ended by time is the end of its last
block. Existing display hazard groups are retained, with unmatched events under Other warnings.
These event-name groups are presentation categories, not CAP event codes. The first
group whose words the event holds is taken, Tsunami first. Short words such as "sea",
"surf" and "rain" match as words, not inside another word, and a hyphen counts as a
space. `tests/cap/test_public_warnings.py` names the group of every event of the GMS
catalogue.

CAP status is preserved, including exercise/test messages, which GMS labels
using its existing banners. Missing/invalid response status is a contract
failure, never an implicit Actual warning. Only display fields are exposed;
private records, staff IDs and internal notes are omitted. `activeCount`
counts displayed Actual alerts only; non-Actual alerts remain visible in groups
with their CAP status for drill labelling. Lifecycle state remains
owned by the existing CAP workflow; this endpoint does not change it.

The endpoint and GMS request use no-store. Database/validation failures return
503; malformed responses, HTTP errors and timeouts render Unavailable in GMS,
not No active warnings. GMS validates the generated Kubb contract. Existing
`/api/cap/latest-active` consumers are unchanged. Publishing an Update retires
only the local messages it validly references. Cancelling publishes a distinct
CAP Cancel message that references the original first and then every earlier
unexpired message of the warning (#913), and requires a reason in its `note`; it preserves the original message identity and XML snapshot. The past endpoint also includes messages
whose information blocks have naturally expired, while replacement links keep
superseded messages out of GMS's Ended list. No database migration.

### Weather product preview

`POST /api/v1/wxproducts/products/preview` accepts `kind`, `values`,
`expectedRevision`, and `changeSummary`. It uses the same browser session/CSRF
and product-kind permissions as authoring. It returns normalized `values`,
publication-readiness `errors`, and UTC `checked_at`, with `Cache-Control: no-store`.
The `warnings` list is empty by default and never blocks publication.
It advises when the bulletin number does not follow the last alert published of the same kind (for a tropical system: of the same system name) that is in force at the issue time, or when it repeats the number of that alert while both are valid.
It says nothing after an All clear, when the last number is not a whole number from 1 to 999, or when the optional `id` names an alert that was published before.
If the numbers cannot be compared, the answer is still 200 and `warnings` says so.
Publishing does not repeat this check: two forecasters who preview at the same time both get no warning.
It does not save, issue, reserve a revision, or grant publication approval.
Content errors return 200 with a nonempty errors list; malformed input returns
422 and unauthorized requests return 401/403. The editor requires a successful
preview before human acknowledgement. Publication rechecks content, expiry,
acknowledgement, and optimistic revision in the existing write operation.
Local form defaults remain editing conveniences; the API supplies the reviewed
schedule. GAA uses the generated Kubb request/response contracts.

### Saved weather revision PDFs (2026-09-17)

FastAPI owns `GET /api/v1/wxproducts/products/{product_id}/revisions/{revision}/pdf`. Staff session and product-kind access are required. It renders the exact stored revision, includes draft/withdrawal/archive labels and preserves forecast text, copied CAP attribution, and validity fields. Downloads do not publish or mutate data. Responses are private/no-store; unknown and inaccessible revisions return 404.

GMS Admin offers separate saved and published revision downloads. Unsaved edits must be saved before export; the published copy remains available independently. The legacy Node sample-page export command is retired. No database migration is needed.

### Forecast and bulletin PDF sheets and draft preview (2026-09-24)

Forecast (morning, midday, evening), Marine Forecast, hazard bulletin, tropical weather outlook and Climate Bulletin revisions render as GMS sheets with WeasyPrint: Jinja2 templates in `src/wxproducts/templates/` (one per layout), prepared by `src/wxproducts/forecast_pdf.py`. Colours are `--gm-*` custom properties generated from a token mirror (a test fails on drift). WeasyPrint needs Pango/HarfBuzz/fontconfig system libraries (installed in both API images and in CI).

All but the Climate Bulletin have the look approved by the owner on 30 December 2026: `weather.html.j2` (frame), `_weather.html.j2` (parts), `weather.css` and `weather_sheet.py`, with `forecast.html.j2` for the four forecasts, `bulletin.html.j2` for hazard alerts and `outlook.html.j2` with `tropical_sheet.py` for the outlook. The Climate Bulletin keeps `base.html.j2` and `sheet.css`.

An alert is marked on the impact matrix only when its square has the colour the alert was issued with. An alert of another colour, or without a level such as an Outlook, keeps its own colour and name everywhere, no square is marked for it, and the page says why.

A published CAP warning has the same look: `warning_pdf.py` with `warning.html.j2`, one page for each part, the strongest first, with a map of its area. `cap` hands over plain data through `src/warning_sheets.py`, because products never import each other. The impact matrix is marked with the likelihood and impact rated on the source alert, otherwise with those read from certainty and severity, and only when that square has the colour of the warning. A Cancel is grey and gives its reason; without a text of its own it says what every warning it ended said, never their advice. An imported warning carries the name and contacts of its sender, and says that we republished it. If the sheet cannot be drawn, the PDF job logs it and writes the plain page of `src/cap/pdf.py`.

**Forecasts (morning, midday, evening, marine):**

- **Page 1:** navy band with logo, title, area and any status (draft, withdrawal, archive copy); issued and valid times with the days in full; the sentence with the alerts named under it in their colour; Conditions beside the four by four matrix, which carries the percentages; on the evening the next four days, each with its own alerts; then the alert cards. The foot has the reference, forecaster, next update, contacts, revision and page.
- **Words:** an alert keeps the word it was issued with (warning, watch, advisory, outlook); without one of these, and for a GMS bulletin, it is an "alert"; the actions are "Low impact", "Be aware", "Be prepared", "Take action now". One alert is a tick in the matrix, several are numbers, the strongest first on every sheet. "No alert in force at ..." is said only under the rule below, and a coming day never says that it has none, or that its list is complete: the snapshot leaves out a bulletin that is published and starts later. Every such day says "See weather.gd", or the heading does when no day has an alert.
- **Pages:** one page, and a second one only for alerts. The renderer tries the roomiest spacing first and sets the longest texts smaller only at the last step. Morning and midday keep the cards that fit on page 1 ("2 more on page 2"); the evening keeps them together on page 2. Text is never cut: a sheet past two pages still prints, and the preview warns.
- **Archive:** saved revisions are PDF/A-3a and PDF/UA-1 in one file; the Climate Bulletin is PDF/A-3b. An image needs `image-rendering: crisp-edges`, or the file only claims the standard; a picture needs a description.
- Publishing never draws a PDF, so a sheet that fails cannot stop a publication.
- **Marine Forecast:** knots, metres with feet beside them, tides, sun and moon in Conditions; then a box for small craft and the weather, and one for the next 24 hours. The small craft line is composed from the alerts.

**Hazard alerts:** a band in the colour of the level names it ("Green alert: Wind", "All clear: Flood / Heavy Rain"); impacts and advice, Conditions, the matrix, and a Details box with the area, the **Alert period** ("From ... until ..., or until superseded by the next issue"), sectors and every other value of the form. One page; longer text runs on and the preview warns.

**Tropical Weather Outlook:** none, one or many systems. Each `GuidanceSystem` is a numbered row (strongest first: hurricane, storm, depression, low, disturbance, wave, trough; then the likelier to form) and a symbol on a map of the tropical North Atlantic when its facts give a place there. The stage of a cyclone is read from its name, because the form does not hold it. A fact without a column is listed under "More about each system"; a missing one says "Not given". Without a structured system the sheet prints the typed text and never says that there is no system. Coast: Natural Earth, public domain.

**Which alerts a forecast prints, and the Climate Bulletin:**

- **Impact-based forecast:** only the captured `advisories` snapshot. The strongest alert is first (red, orange, yellow), then the one that starts first, then the sheet's own hazards (sea first on the Marine Forecast). Each alert prints level, word and title; its period ("From ... until ...", "until further notice"; "Starts later" when it starts after the later of the issue time and the capture time); areas; likelihood and impact in words; what to expect and do; issued time and reference. One that was over at the capture is not printed; one that ends between the capture and the issue hour is, because a forecast can be public before its hour. "No alert in force at 3:00 p.m., Thu 24 Dec" (the time of capture) is said once, and only when a complete snapshot lists no alert and left none out; "No small craft advisory in force at ..." likewise. The small craft line speaks of the hour of issue: a marine alert that ends by then is said to end, not to be in force. A saved snapshot whose last alert was over at the capture says that it is not known. Alerts beyond the eight kept are counted ("N more in force: see weather.gd"). A warning with several parts prints every part that was not over at the capture, each as an alert of its own; two parts are one only when level, areas, period, language, event, description, instruction, certainty and product are all the same, so a translation is an alert of its own. An alert published after the clock of the capture was read, but before the list was, counts. A period bounded at midnight says which day it ends or starts. A text clipped at 400 characters adds "Full text at weather.gd".
- **Climate Bulletin:** two pages; the renderer takes the largest of three type sizes that fits (reading text never below 7.5pt), and text is never cut.
- **Snapshot keys** `areas`, `issuedAt` (per item) and `omitted` (the count left out) are for the sheets; the public product routes leave them out of `values.advisories` and send `complete: false` when `omitted` is above 0. A broken stored snapshot is read as an incomplete one. `complete` is also false when more than 100 CAP warnings are in force. Older snapshots without them print without those lines. Every part of a CAP warning that is not over at the capture is an item, with its own level, areas and period; parts are one item only when level, areas, period, language, event, description, instruction, certainty and product are all the same. With more than eight items, or too much text, every red one is kept first, then the strongest part of each warning, then the other parts by level; what does not fit is in `omitted`. The items are listed the strongest first, then by start. The bulletins are read once, and that read is judged at the capture, by a clock taken after the read (a bulletin replaced meanwhile is gone, so its replacement counts) and at the hour of issue. An All clear that starts after the capture is left out, because the product can be public before then.

`POST /api/v1/wxproducts/products/preview/pdf` (operation `wxproductsPreviewProductPdf`) accepts the `/products/preview` body for every product kind and returns `application/pdf` rendered with the same layout, labelled "DRAFT PREVIEW — NOT FOR ISSUE". Same session/CSRF and product-kind access; no-store; nothing is saved. The editor shows this PDF as its live preview, so the reviewed document is the issued layout.

Structured forecast parameters (flat string values, no contract change): `windDirFrom`/`windDirTo` (16-point compass or `Variable`), `windSpeedMin`/`windSpeedMax`/`windGust` in knots, `seaStateFrom`/`seaStateTo` (WMO code table 3700 terms), `waveHeightMin`/`waveHeightMax`/`swellHeight` in metres, `swellDir`, `swellPeriod` (s), `tide1..4Type/Time/Height`, `condition`, `rainChance`; evening days use the same names with a `dayN` prefix. Marine bulletins use the wind, sea and tide groups, wind bulletins the wind group, coastal bulletins `swellDir`/`swellPeriod`/`swellHeight`; marine and dust bulletins take `visibilityMin`/`visibilityMax` in km (composed `visibility` adds nautical miles and the marine term). The outlook adds optional `formationChance48h`/`formationChance7d` (percent), printed with the NHC words low, medium and high. Live previews are plain PDF. FastAPI composes the legacy `wind`, `seaState`, `swell`, `visibility`, `highTides`, `lowTides` (and `dayN…`) text from them, only for keys the kind defines, so existing consumers are unchanged (a cyclone's `wind` stays free text). FastAPI stamps the signed-in `forecaster` on every product; for forecasts it also stamps `area` and `advisories`: a JSON summary of active public CAP alerts and current GMS bulletins (`{capturedAt, complete, items[]}`) that the PDF draws. CAP and bulletins remain the authoritative warnings.

### Time-aligned observations

`GET /api/v1/wxproducts/observations` is the staff read contract for SYNOP, METAR and SPECI while the SURFACE adapter is being introduced. It returns one canonical record shape with observation and issue times, the source payload, and provenance for TAC, BUFR, IWXXM and WIS2 publication. The endpoint is read-only; SURFACE remains authoritative for operational capture, quality control and WIS2box publication.

### eRegister structured SYNOP workbook

`POST /api/v1/eregister/observations/validate-synop` accepts the structured
FM-12 workbook model used by GMS Admin. It needs `eregister.observe`, `eregister.qc` or `eregister.send` (403 otherwise: it reads the station's settings and earlier observations). Observers key coded groups as on the
paper register (dd=07, TTT=254, PPPP=0149, VV=65, ww=05). The endpoint checks
each entry against the FM-12 code tables and the WMO-No. 306 Vol. I.2 B/C1
regulations and returns `valid`, field-level `issues`, the normalized workbook
and `decoded` SI values (K, Pa, m s-1, m, kg m-2) for later BUFR, TAC and IWXXM
encoders. Each issue has a `severity`: `error` entries are impossible or
malformed and make the workbook invalid; `warning` entries are reporting
practice advice and never change `valid`. Beyond code ranges the endpoint checks
cross-field rules: the iR/ix indicators against the groups present, the pressure
tendency against its change, cloud type and layer amounts against N and Nh,
and wind speeds of 99 or more as three-digit 00fff. GMS Admin validates before saving and
blocks the save on errors only. A workbook with only identification fields is a
NIL report (`decoded.is_nil_report`). Optional entries beyond the original
workbook are the wet bulb (`wet_bulb`), wind gust (`wind_gust`), relative
humidity (`relative_humidity`) and observer initials (`observer_initials`, not
an observation value). With `observed_at` the endpoint also compares the
observation with the saved ones 1 and 3 hours earlier (hour-to-hour warnings).
It returns `expected_metar`, the METAR the observation implies, and when the
workbook carries a typed `metar_text` it warns (field `metar_text`, codes
`metar_*`) on every element that disagrees; these never change `valid`. A typed
wind (also its direction) or temperature that is not possible (`out_of_range`), or a group before any
trend or remark that is not one a report can have (`invalid_format`; its `message`
names the group), is an error, also in a NIL report. A blank inside a group is
removed first. The
METAR dew point is the decoded one (so a `2 9UUU` humidity group works), and
cloud is not compared when N is above 0 but no layer group is keyed. Group 908
is a warning (`unused_supplementary`) until it is confirmed against Vol. I.1. The
endpoint does not save, publish, or
transmit an observation; `POST /api/v1/eregister/observations` stores a
draft (validated, see below). `GET /api/v1/eregister/observations` filters by
`station_id`, `kind`, `state`, `reviewed`, an exact `observed_at` (the record
occupying an hour) and a time range `observed_from` (inclusive) to `observed_to`
(exclusive), both UTC, and pages with `limit` and `offset` (`offset` above 10 million is
`422`). A refused WIS2 or email hand-off after acceptance is stored as a `failed`
send with the reason in `last_error`. Correcting an observation (`POST .../{id}/correct`) holds any queued WIS2 file of
the replaced observation (status stays `queued`, `last_error` "Held while a correction
is pending"): accepting the correction drops the held file (`failed`, "Replaced by a
correction before it was delivered"); rejecting the correction releases it so the
original reading is retried as before.

`POST /api/v1/eregister/observations` answers 422 (`needs_second_person`) for a new
SYNOP of before 1 January 2027 00 UTC that is more than 7 days old: such an hour is
entered as an old hour (`/api/v1/eregister/org/old-hours`). A draft that the register
has already can still be saved.

`POST .../{id}/bufr-override` (`eregister.bufr.override`, never the observer of the observation or
of any observation it corrects) records a reviewer
override of a failed or mismatched BUFR check with a required reason of 10 to 500
characters after cleaning. It lets email and WIS2 send that record as it is; the
record's message and validity do not change, and a correction or a re-encoding ends it.
`409` when the check passed or the observation is rejected or superseded. The override
is stored as `bufr.override` (`by`, `by_name`, `at`, `reason`, `record_sha256`) and audited
(reason and `record_sha256`). Rejecting a correction restores the original with its
override, which applies again while it still matches that record. `bufr` and `iwxxm` on
create and correct bodies are read-only and ignored on write.

`POST .../{id}/review` takes an optional `updated_at`, the value the reviewer saw
when opening the record. If the record was saved or decided since (accept, reject and reopen also move
`updated_at`), the review is refused with `409`; omitting it keeps the earlier behaviour.
The register gives `updated_at` of an observation to the microsecond, so send it back
exactly as received. Only a review, of one observation or of a day, compares a value
without a part of a second to the second: an older page sends it like that. Saves and
decisions compare it exactly.

Recording and reading the register (`POST` and `GET
/api/v1/eregister/observations`, `GET .../{id}/sends`) need one of
`eregister.observe` (role `eregister-observer`), `eregister.qc` or
`eregister.send`; anyone else gets `403`. A saved SYNOP shows on the public
weather site only once it is accepted, so a signed-in account alone is not enough.

_Action keys (#3424, migration `eregistersplits20261212`)._ Each action has its own
key and no longer accepts the broad one: accept, reject, reopen, review and correct
need `eregister.observations.accept`, `.reject`, `.reopen`, `.review` and `.correct`
(any register key admitted them before, so every holder of `eregister.observe`,
`eregister.qc` or `eregister.send` got all five); email and publish need
`eregister.observations.email` and `.publish` (copied from `eregister.send`); the BUFR
override needs `eregister.bufr.override` and station add, edit and settings need
`eregister.stations.manage` (both copied from `eregister.qc`). Review-day has its own
key, `eregister.days.review`, copied only from `eregister.qc` holders (migration
`eregisterdaysreview20261216`; role `eregister-qc`). Observers and senders hold
`eregister.observations.review` but cannot review a whole day. Apart from that
key, nobody gained or lost access; an organisation can now narrow one
action through roles.

_Historical records (additive, 11 Nov 2026)._ Register state `historical` marks imported
archive records (the hourly sheet importer with `--historical`, or the one-off
`scripts/mark_imported_historical.py` for drafts it saved earlier). They are official
as recorded: never sent (email and WIS2 answer `409` whatever
`EREGISTER_SEND_REQUIRE_ACCEPTED` says), never in the acceptance queue
(`state=draft,qc_pending`), cannot be accepted, rejected or reopened, but can be reviewed
(`reviewed` or `query` with a note) and corrected (the original becomes `superseded`; the
correction is saved as `historical` too). The `state` filter of the list accepts
`historical`. `POST /api/v1/eregister/observations/review-day` (`eregister.days.review`) takes
`station_id`, `date` (a Grenada local day, `YYYY-MM-DD`), `outcome` (`reviewed` or
`query`) and a `note` (required for a query); it marks every reviewable SYNOP of that
day (historical, draft, qc_pending and accepted) that is not yet reviewed, skips the
reviewer's own records and records already reviewed, audits each mark, and answers
`{reviewed, skipped_own, skipped_already, skipped_changed}`. Problems in a record do not exclude it. The optional `seen` (a list of `{id, updated_at}` as loaded, at most 500) is the stale-record guard: when sent, a record missing from it or saved since (compared as in the single review) is skipped and counted in `skipped_changed`, never marked; omitted, nothing is guarded and `skipped_changed` is 0. The call needs `eregister.days.review` (the single review needs `eregister.observations.review`, which does not allow it). A correction of a historical record is saved as `historical`, so it is never sent or queued for acceptance. `GET .../public/current` ignores historical records.
Public `PublicObservation.status` gains `historical`, and a month summary's
`provisional` flag does not count historical records as provisional.

#### eRegister entry rules (owner decisions, 23 Oct 2026)

- _Typed visibility._ The workbook field `visibility_km` (kilometres, for example
  `18` or `0.8`) is what the observer types; the coded `visibility` (VV, Code
  table 4377) is calculated from it, rounding down. A text that is not a
  non-negative number is an error (`invalid_km`).
- _Calculated humidity._ With `air_temp`, `wet_bulb` and the keyed
  `station_pressure`, the dew point, vapour pressure and relative humidity are
  calculated (psychrometer equation, Magnus formula over water; `derive.py`).
  `validate-synop` returns them in `normalized` (`dew_point`,
  `relative_humidity`), and a saved observation stores them in its `body`. A row
  without a wet bulb or station pressure keeps whatever dew point was keyed.
- _Barometer as read and the pressures._ `barometer_reading` (paper column 17) is
  the reading in hPa with one decimal. The pressures come from it with the
  station's fixed amounts (owner confirmed for 78958 on 24 Oct 2026): station
  pressure = barometer + `total_correction_hpa` (0.0); QFE = station pressure +
  `qfe_offset_hpa` (0.3); mean sea level pressure = station pressure +
  `sea_level_offset_hpa` (1.0); QNH = mean sea level pressure + `qnh_offset_hpa`
  (0.1). Barometer 1012.8 gives group 3 `0128`, QFE 1013.1, group 4 `0138` and
  QNH 1013.9. The server fills a blank `station_pressure` or `msl_pressure` from
  this rule (returned in `normalized`, stored in the saved `body`), returns
  `decoded.qfe_pa` and `decoded.qnh_pa`, and keeps a keyed group 3 or 4 but warns
  (`station_pressure_mismatch`, `sea_level_mismatch`) when it differs.
- _Station settings._ `GET` and `PUT /api/v1/eregister/stations/{station_id}/settings`
  hold the four amounts. 78958 is seeded by migration `eregister_0006`; another
  station's amounts are `null` (listed in `pending`) until staff enter them, and
  nothing is assumed for it. Reading needs register staff access; `PUT` needs
  `eregister.stations.manage` and all four keys (an explicit `null` clears one; a missing key is
  `422`, so `{}` can no longer clear everything). Each change writes a change-history
  entry (`eregister_station_settings`, readable by `eregister.qc` or
  `eregister.send`) with the amounts before and after and the actor.
- _Send switch (#4228)._ `GET .../settings` also returns `sends_enabled` (`false` for a new station).
  `PUT /api/v1/eregister/stations/{station_id}/sending` with `{"enabled": bool}` (key
  `eregister.stations.sending`, audited as `eregister_station_settings`; `404` unknown
  station) turns the WIS2 and email sends queued by `.../accept` off or on. Off, accepting
  only records the hour, and a hand send (`.../publish`, `.../email`) is refused with `409` and
  an audit entry (`eregister_send_refused`).
- _First hour to send (#3041)._ `GET` and `PUT .../settings` and `PUT .../sending` also return
  `send_from` (UTC, `null` until set), and the `sending` body takes an optional `send_from`, a whole
  hour with a time zone (`422` otherwise). Every earlier hour is record only, as with the switch
  off. **Behaviour change:** `{"enabled": true}` is now `409` while no `send_from` is stored;
  omitting it keeps the stored one. Changing it while sending stays on is `409`. `GET
  /wmo-deliveries` counts unsent hours before it as `sending_off`.
  `PUT .../sending` also takes an optional `expected_send_from`, the first hour the caller read
  (`null` for none). When present and no longer stored, nothing changes (`409`).
  Omit `expected_send_from` when turning sending off.
- _Station registry._ `GET /api/v1/eregister/stations` (list; `include_inactive=false`
  hides retired ones), `POST` (add, `201`), `GET /stations/{station_id}` and
  `PATCH /stations/{station_id}` (edit the keys sent; `station_id` is fixed). A
  station has a `wigos_id` (format `0-<issuer>-<issue>-<local>`, unique, `409` if
  taken), `source_kind` (`manual` observer or `automatic`), `manual_hours_utc`
  (manual only and required, non-empty; the derived `schedule` is `manual`, `hybrid`
  or `automatic`) and `active`. An automatic station with hours, or a manual one with
  none, is `422`. Reading needs register staff access; changes need `eregister.stations.manage`
  and write a change-history entry (`eregister_station`, create or the fields before
  and after). The WIS2 publish gate refuses an inactive station. 78958 stays the
  manual station; the automatic station is added here once GMS confirms its WIGOS
  identifier (migration `eregister_0007`, additive). A `wigos_id` is set once and never
  changed; 78958 can only be renamed. An optional `aerodrome_icao` (four capital letters,
  null allowed; migration `eregister_0010`, 78958 seeded `TGPY`) is the aerodrome in the
  METAR `validate-synop` returns as `expected_metar`; unset uses `TGPY`.
- _Special groups and listings._ Typed `s3_special_phenomena` groups are sent in the
  order keyed, after the gust and `s3_group_909` built from their own fields; a typed
  group with the same 9SpSp prefix as one of those is dropped and warns
  (`duplicate_special_group`). `GET /observations` checks each stored row as saved,
  without the station's current pressure amounts.
- _Stored body is the record._ Calculated fields (visibility code, dew point,
  relative humidity, groups 3 and 4) are filled in when a body is written (validate,
  create, correct) and never on read, accept or send, so what QC accepted is what the
  TAC and the WIS2 CSV carry. `barometer_reading` is `^\d{3,4}(\.\d)?$` (ASCII digits,
  500 to 1100 hPa) and `visibility_km` is `^\d+(\.\d+)?$` (no sign or exponent).
- _Reporting hours._ All 24 UTC hours are keyed by hand at station 78958, so no
  hour is "non-synoptic". Advice (warnings only): Tx and Tn every 6 hours (00, 06,
  12, 18 UTC), 24 hour rainfall at 12 UTC, the 24 hour pressure change (groups
  `58` and `59`) every 3 hours at 78958 only, the rainfall group `6RRRtR` at every
  main hour. The 3 hour tendency group `5appp` is checked when keyed and never asked
  for. The daily sunshine group `55SSS` is not reported (a keyed value is decoded and
  warned).
- _Extra fields._ `s3_group_909`, precipitation timing and duration (909Rtdc:
  the Region IV group 9SpSpspsp with SpSp 09, reported with 6RRRtR; five digits
  starting 909, Rt and dc not decoded, passed through into
  section 3) and the instrument chart time marks `time_mark_anemograph`,
  `time_mark_barograph`, `time_mark_rain_recorder` and
  `time_mark_thermohygrograph` (free text, not observation values).
- _Empty values._ At every hour an empty visibility, total cloud, wind, air
  temperature, wet bulb or pressure gets a note (`missing_value`, a warning). A slash
  means not observed and gets none.

#### eRegister send actions

`POST /api/v1/eregister/observations/{id}/email` and `.../publish` (permission
`eregister.send`, body `{"resend": false}` optional, `202` with an
`ObservationSend`) queue a saved SYNOP: the first emails the FM 12 text and a
decoded summary to `EREGISTER_OBS_RECIPIENTS` through the notifications outbox,
the second writes a csv2bufr CSV for wis2box through an ARQ job with retries.
`GET /api/v1/eregister/observations/{id}/sends` lists the history (`target`
`email` or `wis2`, `status` `queued`, `sent` or `failed`). Partial email delivery
uses `failed` with a count-only `last_error` beginning with "Email reached ".
Errors: `404` unknown observation, `409` no recipients or WIS2 not configured,
rejected or superseded or non-SYNOP observation, or already sent without
`resend`, `422` the stored workbook fails validation.
Details: `docs/operations/eregister-wmo-conformance.md`.

#### eRegister QC, review and corrections

`POST /api/v1/eregister/observations/{id}/accept`, `.../reject` and `.../reopen`
(body `{"reason": "..."}`, `200` with the `RegisterObservationRead`) move a SYNOP
between `draft`/`qc_pending`, `accepted` and `rejected`. Each request may include
the `updated_at` shown when the entry was opened. If the stored time is another
one, the API returns `409` and leaves the entry unchanged.

Each needs its own key: `eregister.observations.accept`, `eregister.observations.reject`
and `eregister.observations.reopen`. The three eRegister roles hold all three, so
the observer accepts their own observation alone, there is no required second
person. Accepting validates the workbook (`422`) and then queues the WIS2 file
and the email at once (best effort: a refused hand-off, for example an hour the
automatic source owns, never undoes the acceptance; see `GET .../sends`).
`reject` and `reopen` need a reason; `reopen` (and `reject`) is `409` once a WIS2
file was queued or sent. The staff `RegisterObservationRead` carries
`allowed_actions`: the QC actions its state allows (`accept`, `reject`, `reopen`,
`correct`; `accept` only for a SYNOP), from the table in
`src/eregister/transitions.py`. It depends on the state and kind only, so a WIS2
file or email already queued or sent can still refuse `reject`, `reopen` or a
re-save with `409`, and the permission checks still apply. A different person is
required for only two things: the review (`POST .../{id}/review`, not by the
observer) and the BUFR check override (`POST .../{id}/bufr-override`, not by
anyone who recorded the row or a row it supersedes). The
anonymous `public/*` routes do not carry it. Rejecting a correction (a row with `supersedes_id`)
releases the held WIS2 file of the observation it replaced and, in the same
transaction, puts that `superseded` observation back to the state it had before
(`accepted`, or `draft`/`qc_pending` for a never-accepted one) with its own QC
notes, and returns the publish gate to it if the correction had taken it, so the
hour can be sent, reopened or corrected again (audited as `restore`).

`POST .../{id}/review` (body `{"outcome": "reviewed" | "query", "note": "..."}`,
a note is required for a query) records an optional second look by register staff
other than the observer. It sets `review_outcome`, `review_note`, `reviewed_by`
and `reviewed_at` on the record, is audited, changes no state and never holds
back WIS2 or email. `GET /observations` takes `state=` (comma separated, for
example `draft,qc_pending`), `reviewed=true|false` (the review queue is
`state=accepted&reviewed=false`), `limit` and `offset`, and returns `total`.
SYNOP rows carry `coded` (the FM 12 row), `issues` (validation findings,
warnings included) and `actor_name` (who recorded it: first and last
name, or null when the account has none to show; never an email address).

`POST /observations` validates a SYNOP: errors (including a keyed day or hour that
differs from `observed_at` in UTC) are `422` with `detail.message` and
`detail.issues` (`EregisterValidationError`; the same body on `correct` and
`accept`); warnings pass. On those routes the 422 is documented as
`EregisterValidationError | ValidationErrorResponse`, since a malformed request
answers the request validation body instead. Review, reject, reopen, email and
publish document `ApiError | ValidationErrorResponse`, because their 422 detail
is a string.

There is one live observation per station, time and kind (partial unique
index): saving again as the observer of an unsent draft
updates it in place (`200`, same `id`); otherwise `409`. A form says what it saw, in the
query: `expect_empty=true` for an hour without an entry, or `updated_at` of the draft it
shows. When the hour holds anything else by then, also the same account's own draft from
another tab, or when the draft was rejected since, the answer is `409` and nothing
changes. Both are optional, and in the query
because an API without them refuses unknown fields in the body but not in the query.
`POST .../{id}/correct` (body `{"body": {...}, "reason": "..."}`, `201`) saves a
replacement that supersedes the observation (`supersedes_id`); the old row
becomes `superseded` and stays listed (the UI shows it struck through). `409` when
it is rejected or already superseded, or when the optional `updated_at` in the query (the
entry the observer chose to replace) is not the stored one: then nothing changes. Accepting a replacement of an hour already
sent to WIS2 sends a correction (`ObservationSend.is_correction`, with the BBB indicator
`CCA` for the first correction and `CCB` for the next in
`ObservationSend.correction_indicator`). An email is one when another report of the
station for the same time went out, by email or to WIS2: then the subject starts `COR` and
the text carries the indicator, the letter after the highest one emailed for that time. A
replacement of a draft nobody received is an ordinary report, and a repeat of the same
report keeps the label of the first email. An email whose observation was replaced or
changed while it waited is a `409`, as for WIS2. When the database stops the hand-off after
an approval, the approval still answers as saved and the send history lists it as failed. Each
correction is audited on both rows (`correct`). `POST .../validate-synop` also takes an
optional `observed_at` to run the same time check, and `is_correction` to get
`expected_metar` with the `COR` modifier. An `observed_at` of 20 hours ago or more gets the
warning `long_past` on `day`, except for a correction: the form takes the month from its
clock, so a mistyped day can land a month back. It is never refused, because missed hours
are keyed late from paper. The list gives the same warning for an entry that waits for
approval and was entered 20 hours or more after its hour (not for a correction or an
imported sheet). A correction that leaves out `station_name` or `aerodrome_icao` keeps the
value of the entry it replaces; `null` clears it. `.../publish` (WIS2) answers
`409` unless the observation is `accepted`; `.../email` also answers `409` unless the
observation is `accepted` (`EREGISTER_SEND_REQUIRE_ACCEPTED`, default true; false lets a validated
draft be emailed). Every decision and review
is audited (`eregister_observation`).

### GAA operational catalogues

`GET /api/v1/janitorial/spec` and `GET /api/v1/transport/spec` are authenticated
read contracts for the GMS Admin Janitorial and Staff Transportation pages.
FastAPI owns the database connections, Alembic histories, SQL reads, and
response shapes; the web app only renders the generated Kubb contracts. Existing
catalogue rows are adopted in place by the domain migrations, and no write or
seed operation is exposed by these routes. `GET /api/v1/transport/spec` is
deprecated: it reads the frozen v1 catalogue and does not follow published
timetable versions.
`GET /api/v1/janitorial/spec` keeps its v1 shape, needs `janitorial.view`, covers the
buildings in scope and omits inactive buildings, sections, areas and tasks; gaa-admin reads the scoped
`/janitorial/catalogue` instead (below).

### Staff transport timetable

The versioned staff-bus timetable (`transport_0003`) backs the gaa-admin bus
portal and will back the driver and staff apps. Routes, shifts, stops and
service calendars are a registry edited in place; trips and stop times belong
to a timetable version.

| Route                                                        | Access                        | Contract                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------ | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /transport/access`                                      | signed in                     | Which portal actions the caller may take; UI hint only, the API still enforces each permission                                                                                                                                                                                                                                     |
| `GET /transport/timetable/current`                           | signed in                     | Timetable in force today (Grenada): the published version with the latest effective date on or before today, latest publication winning a same-day tie; 404 before any is in force                                                                                                                                                 |
| `GET /transport/catalogue`                                   | signed in                     | Routes, shifts, stops (with routes serving them today), service calendars — reference data the staff and driver apps also need                                                                                                                                                                                                     |
| `POST /transport/routes`, `PUT /transport/routes/{route_id}` | `transport.timetable.manage`  | Route numbers unique (409)                                                                                                                                                                                                                                                                                                         |
| `POST /transport/stops`, `PUT /transport/stops/{stop_id}`    | `transport.timetable.manage`  | Stop codes unique (409); latitude and longitude given together or not at all (422)                                                                                                                                                                                                                                                 |
| `GET /transport/timetable/versions[/{version_id}]`           | `transport.view`              | Versions newest first with `state` (`draft`, `scheduled`, `current`, `superseded`, `discarded`); each version carries `allowedActions` (`edit`, `publish`, `discard`, all only while a draft; computed from the status alone, permissions and validation are still checked on the call); detail adds trips and validation `issues` |
| `POST /transport/timetable/versions`                         | `transport.timetable.manage`  | Starts the single draft as a copy of the version in force; 409 if a draft exists                                                                                                                                                                                                                                                   |
| `PUT …/{version_id}`, `POST …/{version_id}/discard`          | `transport.timetable.manage`  | Draft only (409 otherwise)                                                                                                                                                                                                                                                                                                         |
| `POST/PUT/DELETE …/{version_id}/trips[/{trip_id}]`           | `transport.timetable.manage`  | Draft only; references checked (422); a PUT replaces the whole ordered stop list                                                                                                                                                                                                                                                   |
| `POST …/{version_id}/publish`                                | `transport.timetable.publish` | Effective date today or later (422); `error` issues block publishing (422), `warning` issues do not                                                                                                                                                                                                                                |

Times are `HH:MM` after service-day midnight and may pass `24:00` (GTFS
convention) for night trips. Stop `timepoint: false` marks an approximate time;
the v1 group times are migrated as approximate. Route 6 trips are migrated as
`awaiting_confirmation` pending GAA HR.

Publishing also moves runs that already have a driver, a check-in or a
cancellation, and that are not due yet, to the same bus in the new version. The
answer is the version plus `lostAssignments`: the drivers whose bus is not in it.
Cancelled runs that had not started move in the same way. Of several buses that leave together, the one with
the same stops is the same bus. When that leaves a doubt, nothing moves: the run is in
`lostAssignments`, a cancelled one with `cancelled: true` and maybe without a driver.
A cancellation that kept its driven trip is reported when a later publication
first makes the matching bus unclear. A run that one version dropped does not
come back with a later one.

### Staff bus runs

A run is one published trip on one service date. Service dates are from
2000-01-01 to 2199-12-31 (422 outside).

- `GET /transport/admin/runs` (`transport.view`): the office board of one day, with
  `lostAssignments` of that day.
- `GET /transport/me/stops/{stop_id}/next-bus`: up to three buses still to call today.
  With fewer than three, `firstBusTomorrow` is given too; null then means that no bus
  calls there tomorrow. No arrival time is estimated. `justCalled` names the buses whose
  driver marked the rider's boarding stop in the last ten minutes: a check-in is still
  taken.
- `POST /transport/me/run-steps`: a `stop` or `undo` names the stop by `stopSequence` and
  `stopId`, one never without the other (422). When a new timetable has put another stop at
  that place, the answer is 409 and nothing is marked.
- `correctsKey` (optional, `undo` and `reopen` only, else 422) is the `Idempotency-Key` of
  the mark that is taken back; a run gives it as `undoStopKey` and `reopenKey`. When
  another mark stands in its place, nothing changes (`applied: false`).
- `POST /transport/me/check-in-undos` takes back the check-in of the named trip, or of the
  same bus in a newer timetable (409 when two buses fit). It never deletes two.
- `pressedAt` (optional, the phone's time) on `POST /transport/me/check-ins` and
  `/check-in-undos` names one check-in. An undo that names an older one leaves a newer
  check-in alone (`removed: false`); a check-in that was taken back answers 409 when it is
  sent again.
- Check-ins, undos and saved stops share a limit of 5 in 10 seconds per person (429).
  The Bus app keeps them and sends them again later.
- `runId` in the answer to a check-in and in `cancelled` of the next-bus answer is the
  run. It stays the same when a new timetable gives the run another `tripId`.
  A bus cancelled after it started is shown at stops in either timetable. When
  both serve the stop, `scheduledAt` uses the timetable in force. The rider's
  cancellation stays visible through the later finish, including after midnight.
- `PUT /transport/me/saved-stop`, check-ins and undos answer 409 when the account was
  deleted meanwhile.
- `GET /transport/me/stops/{stop_id}/timetable`: all times at a stop; `departs` is when
  the bus leaves its first stop.
- `scheduledAt` (next bus and cancelled buses) and `time` (timetable of a stop) are null
  when the timetable gives no time for a stop on the way from the airport.

### Stores requisition

The gaa-admin Stores module (routes still under `/salesbus`) is backed by the
`stores` schema of the main database. Callers are placed by their HR employment
record; a client never supplies an organisation or department.

| Route                                                                                                 | Access                                            | Contract                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /stores/access`                                                                                  | employed staff                                    | Organisation, department and which actions the caller may take; UI hint only                                                                                                              |
| `GET /stores/items`, `/locations`, `/stock`, `/stock-movements`                                       | `stores.view`                                     | Organisation-scoped reads; items carry total `on_hand`                                                                                                                                    |
| `POST /stores/items`, `PATCH /stores/items/{item_id}`, `POST/PATCH /stores/locations[/{location_id}]` | organisation-wide `stores.manage`                 | SKU and location code unique per organisation (409); items and locations are deactivated, never deleted                                                                                   |
| `POST /stores/stock-movements`                                                                        | organisation-wide `stores.manage`                 | `RECEIPT` adds, `ISSUE` removes (reason required), `ADJUSTMENT` sets the counted level (reason required); stock below zero is refused (409)                                               |
| `GET /stores/requisitions[/{requisition_id}]`                                                         | `stores.view`                                     | Own requisitions, non-drafts in departments covered by `stores.approve` or `stores.manage`, and approved sources for eligible preparers (below). Other records return 404. |
| `POST /stores/requisitions`, `PATCH …/{id}`, `POST …/{id}/submit`, `POST …/{id}/cancel`               | `stores.request`, requester only                  | `submit: true` on create files and submits at once; edits only while a draft                                                                                                              |
| `POST …/{id}/approve`, `POST …/{id}/reject`                                                           | `stores.approve` for the requisition's department | Never the requester (403); approval may lower line quantities; rejection needs a note                                                                                                     |
| `POST …/{id}/deliver`                                                                                 | `stores.manage` for the requisition's department  | Partial delivery allowed; stock is decremented in the same transaction; shortfall 409, over-delivery 422                                                                                  |

Stock movements and deliveries accept an optional `Idempotency-Key`. For 24 hours,
the same caller, key and body (and requisition for a delivery) replay the original
answer with `Idempotency-Replayed: true` after the current access check. Reusing
the key for a different request in the same organisation and route scope returns
409. A refused booking leaves the key available for a corrected request.

### Stores purchase orders

Under `/api/v1/stores/org/purchase-orders` (#1894), send the bearer token and
`X-Barrels-Organisation`. All routes return 404 while `purchase-orders` is off.
See [roles](auth-reference.md#purchase-orders) and [approval rules](stores-reference.md#purchase-orders-1894).

While enabled, the requisition list, count and detail also include approved
requisitions in the preparer's current employment department, even after linking
an order. This requires a live purchase desk with `purchasing.orders.read`,
`purchasing.orders.write`, `workorders.assets.read` and `stores.view`. It grants
no action on the requisition or access to its history. `mine=true` still lists
only the caller's own requests.

| Method and suffix | Result or input |
| --- | --- |
| GET collection | Newest first, `can_create`, `can_manage_settings`, `page`, `size`, optional `status`, `mine` (preparer), `waiting_for_me` (includes backups), `requisition_id`, `asset_id`, `budget_year` |
| GET /{id} | Terms, lines, version, rounds with levels and decisions, a `people` list, current one-based step, eligible people, blocked state and remedy, personal action flags |
| GET /{id}/print | After approval only, frozen supplier copy with number, issue year and approval timestamp |
| POST collection | Draft with requisition ID, supplier, asset ID, budget reference and year, currency and one line with source line ID and full `amount_minor` |
| PUT /{id} | Replace draft terms for the same requisition with the version read |
| POST /{id}/submit or /withdraw | Send the version read |
| POST /{id}/approve, /return or /reject | Send version, round and step as read, plus a reason for return or rejection |
| GET /signers | Department signer directory for setup |
| GET /settings?currency=… | Current settings or null |
| PUT /settings | Currency, ordered levels and current version (zero for first save), returns the new version and settings |

Use `people` to resolve the requester, preparer, frozen signers and backups,
and decision actors by account ID. Names are resolved live for readers of the
order, including past signers who moved departments. Erased accounts display
“Former staff member”. A name can be null. The collection and supplier print
copy carry no staff names.

Order writes require `Idempotency-Key` and return detail (200). Retry the same
request with the same key after a lost answer. Replay returns current detail
under current access with `Idempotency-Replayed: true`. A changed payload under
the same key or a stale version returns 409. Refresh before acting again.
Invalid terms return 422. Missing authority returns 403 and orders outside
the reader's scope return 404. Settings use version checks alone.

### Stores budget requests

A department asks to spend from its budget on one item (#1894; pages in Ops at `/<org>/budget`). Same
tenancy as requisitions: organisation and department come from the asker's
employment record, never from the client. A request is decided in three steps
in a fixed order (department manager, director, general manager), then the
accounts office receives it. All under `/stores`.

- `GET /stores/budget-requests` (`stores.budget_request.read`, or
  `stores.budget_request.read_as_deputy`, which opens no department): own requests plus the
  non-draft ones of departments in scope. Filters: `status`, `department_id`,
  `mine`, `waiting_for_me` (exactly the requests the caller can decide now, worked
  out in the query before paging). A request outside the caller's reach, and another
  person's draft, is 404 on `GET …/{id}`.
- `POST /stores/budget-requests`, `PATCH …/{id}` (`stores.budget_request.write`,
  asker only, draft only): amounts are minor units with a three-letter currency;
  balance and `over_budget` are worked out in the answer. A `substitute` needs
  `replaces_item` and `substitute_reason` (422). A new request needs the header
  `Idempotency-Key` (400 without it). The same request sent
  again with the same key answers the first one as it is now, for as long as it exists;
  the same key with other content is 409.
- Every request answers `nobody_can_sign`: it waits for a step, or for the accounts
  office, that nobody who holds the role may take. The asker and whoever can repair it
  are told, once each time it happens.
- `POST …/{id}/submit` (`stores.budget_request.submit`), `POST …/{id}/cancel` (asker
  only, until the first yes of the round). A change, a submit and a cancel name the
  `revision` and `round` the asker was looking at (required; every change of the draft moves
  `revision` on); another one is 409. A submit starts a round: a step the asker
  holds for that department is recorded as `not_needed` and nobody signs it. When
  the asker holds the last step, the organisation's deputy signs it; with no deputy
  named, or the deputy being the asker, submit answers 409.
- `POST …/{id}/approve`, `…/reject`, `…/return` (the key of the step the request
  waits at: `approve_manager` and `approve_director` for the request's department,
  `approve_general` for the whole organisation, or the named deputy): never the
  asker's own request (403), never twice in one round (409), a caller who holds
  another step of the request or arrives after it moved on gets 409. The body names
  the `step` and `round` the caller was looking at (required); checked under the row
  lock, a request that moved on since answers 409. When nobody else is left to sign,
  the organisation gives the role to one more person, and the request goes on. A
  deputy reads a request only while it waits for them or after deciding on it.
  Submit and change need the asker's present department to equal the request's (409
  otherwise; cancel stays possible), and submit checks the deputy again. Reject and
  return need a note; a return makes the request a draft again and starts a new round.
  Every decision is an inserted row, listed in `decisions` with names, every round.
- `POST …/{id}/receive` (`stores.budget_request.receive`, whole organisation): the
  accounts office takes over an approved request; optional `note` up to 100 characters.
- `GET` and `PUT /stores/budget-deputy` (`stores.budget_deputy.manage`, whole
  organisation): read and set the deputy, an active employee of the organisation who
  already holds a role with `stores.budget_request.read_as_deputy` (the seeded role
  `stores-budget-deputy`) or `stores.budget_request.read`, else 422 with that role named. Nobody names themselves (422).
  A deputy named by the person who asks does not count for that person's own requests
  (submit answers 409; another administrator names the person again). A request keeps the deputy it reached the last step
  with while that person can still sign; with none who can sign it says
  `waiting_for_deputy`, the holders of `stores.budget_deputy.manage` are told (number
  only), and it goes to the next person named, who is told how many wait (additive field). Decisions in `decisions` also
  carry `requested_amount_minor`, `currency` and `by_deputy`; the requested amount is
  above zero and the currency is XCD, USD, EUR or GBP. The deputy answer also says
  `can_sign`, `waiting_count` (requests that wait for this deputy),
  `waiting_for_other_count` (those that stay with an earlier deputy who can still sign) and
  `waiting_for_nobody_count` (those that nobody can sign until a deputy is named), numbers only;
  the same people are told when the deputy can no longer sign, or can again.
- `PUT /stores/budget-deputy` accepts two independent checks. The optional
  `replaces` compares the deputy's user ID. The optional `state_key` compares
  the appointment and detects a new appointment of the same person. Omit either
  to skip that check. Null expects no appointment. A mismatch returns 409.
  `GET /stores/budget-deputy/people` (same
  key) lists who can be named: name and department of the active employees with the right
  to read as deputy, without the caller. A second approval of the same step by the same
  person is 409 with "This was saved already".
- `GET /stores/access` also answers `can_read_budget_requests`,
  `can_write_budget_requests`, `budget_steps_held`, `is_budget_deputy`,
  `can_receive_budget_requests`, `can_manage_budget_deputy` and `department_name` (additive).

## OpenAPI and generated-client rules

FastAPI is the source of truth for the committed OpenAPI document. Regenerate it
before running Kubb:

```bash
cd apps/api/fastapi
uv run --frozen --package fast-back python -c "from src.main import app; import json; json.dump(app.openapi(), open('openapi.json', 'w'), indent=2)"
cd ../..
pnpm generate:api-client
pnpm check:drift
```

The full generated list of routes, with zone, auth and operation IDs, is in
`docs/api/routes.md`; regenerate it with `pnpm generate:api-routes`.

Operation IDs use a stable domain-prefixed camel-case convention such as
`capGetAlert`, `hrCreateLeaveRequest`, and `authLogin`. They are unique public
contract identifiers because Kubb uses them for generated clients and hooks.

Public request and response shapes use Pydantic schemas derived from
`src.models.BaseModel`; SQLAlchemy models remain persistence-layer types.
Datetime responses use `UtcDateTime` and retain OpenAPI `format: date-time`.
Meaningful finite values use named enums, and intentionally opaque maps must be
listed in the schema guard exemption registry.

Every operation should declare a useful summary, description, response model or
explicit raw-media response, success status, and realistic error responses.
Validation failures use the typed `ValidationErrorResponse` envelope; application
errors use the typed `ApiError` envelope.

## eRegister persistence verification — 23 September 2026

Observation creation now uses native datetime values and typed JSONB SQL
bindings. The request/response contract is unchanged. Host-backed tests verify
save/reopen of nested workbook data and optional artifact metadata, UTC response
serialization, draft state and anonymous write denial. Caller-supplied artifact
metadata is not proof of generated or validated BUFR/IWXXM. Lifecycle and
domain-level author/reviewer permissions remain separate acceptance gaps.

### Janitorial portal

The supervisor problem list and responses to taking or sorting a report include
`handledByMe`. It says whether the requesting account last took the report on.
`handledBy` remains the display name in the supervisor and cleaner reads.

`janitorial_0002` adds sites (GND, CRU), area codes, space types, APPA target
levels, contractor staff, building grants, shifts and a `change_events` history
to the separate janitorial database. It backs the gaa-admin `/janitor` portal and
will back the janitor PWA. Every edit sends `expectedRevision`; a stale revision
or duplicate is 409, and each accepted write records history in the same
transaction. Records are deactivated, never deleted. Staff and grant holders are
Barrels Login users referenced by id; names come from the auth service.

**Recent code:** a superuser who gives or takes away a building, links a
contractor's organisation, adds a staff member, switches a contractor or staff member
on or off, moves a staff member to another contractor, or sets a site's client or
contractors needs a fresh step-up (403 `step_up_required`, ADR-0070 section 3). A
`janitorial.scope.manage` or `janitorial.staff.manage` holder does not. A new name, role
or badge number needs none.

**Scope:** role permissions say what a user may do; active building grants say
where. Superusers and `janitorial.scope.manage` holders act on every building;
anyone else only on granted buildings (none by default).

| Route                                                                                                          | Access                                                                                                     | Contract                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /janitorial/access`                                                                                       | signed in                                                                                                  | Portal flags plus `buildingIds` (null = every building); UI hint only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `GET /janitorial/catalogue?site=`                                                                              | `janitorial.view`                                                                                          | Sites, then buildings in scope with sections, areas (`code`, `spaceType`, `cleanlinessLevel`, `quantity`), tasks and bundles; inactive rows included                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `GET /janitorial/sites/{id}/links`                                                                             | superuser or `janitorial.scope.manage`                                                                     | A site's client organisation and serving contractors with dates (#2926)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `PUT /janitorial/sites/{id}/client`                                                                            | superuser or `janitorial.scope.manage`                                                                     | Sets or clears the site's client organisation (`organisationSlug`, `expectedRevision`); unknown or inactive slug 422, history row written                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `PUT /janitorial/sites/{id}/contractors/{contractorId}`                                                        | superuser or `janitorial.scope.manage`                                                                     | Links a contractor to a site from `startsOn` to `endsOn`; repeat to change dates (one row per pair)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `POST /janitorial/buildings`                                                                                   | `janitorial.catalogue.manage` + all-building scope                                                         | New building at a site                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `PATCH /janitorial/buildings/{id}`, `POST/PATCH /janitorial/sections[/{id}]`                                   | `janitorial.catalogue.manage` + building in scope                                                          |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `POST/PATCH /janitorial/areas[/{id}]`                                                                          | `janitorial.catalogue.manage` + building in scope                                                          | Code assigned on create (`GND-A0010`); omitted space type and level inferred from the name                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `POST /janitorial/areas/{id}/tasks`, `PATCH /janitorial/tasks/{id}`                                            | `janitorial.catalogue.manage` + building in scope                                                          | Activity names matched by slug, never duplicated                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `GET /janitorial/staff`                                                                                        | `janitorial.view`                                                                                          | Contractors and staff with Barrels Login name and account state. Superusers, `janitorial.scope.manage` and `janitorial.staff.manage` get everybody, with email and badge number; others get who is rostered in their buildings, plus with `janitorial.shifts.manage` who they may roster at their sites, with both null. `canRoster` says who the reader may give a new shift; an old shift keeps the name only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `POST/PATCH /janitorial/contractors[/{id}]`, `POST/PATCH /janitorial/staff[/{id}]`                             | `janitorial.staff.manage`                                                                                  | Staff added by Barrels Login email (404 if no account; 409 if already staff or badge taken)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `PUT /janitorial/contractors/{id}/organisation`; optional `organisationSlug` on `POST /janitorial/contractors` | superusers and `janitorial.scope.manage` only (403 otherwise; create also needs `janitorial.staff.manage`) | Links the contractor to the active platform organisation that owns its uploads; the PUT body is `{organisationSlug, expectedRevision}` (`expectedRevision` is the contractor revision as last read, required; stale is 409), and a denied call is logged as `Permission denied` for `janitorial.scope.manage` (`GET /janitorial/me/photo-upload` then answers `ready: true`). Unknown or inactive slug 422; stale revision or an organisation another contractor already uses 409 (one contractor per organisation); once the contractor has any photo the link cannot change (409). Contractors show `organisationId`, `organisationSlug` (null until linked) and `organisationLocked` (photos exist, so the link is frozen); the organisation must have the janitorial app enabled (422 otherwise). History row `organisation_linked` |
| `GET/POST /janitorial/grants`, `POST /janitorial/grants/{id}/revoke`                                           | `janitorial.scope.manage`                                                                                  | Grants by email and building ids; held buildings skipped; revoke is 204 and kept in history                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `GET /janitorial/shifts?site&from&to`                                                                          | `janitorial.view`                                                                                          | Shift patterns (none for a site without a building in scope), zones whose areas are all in scope, and their assignments (range ≤ 62 days)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `GET /janitorial/buildings/{id}/shift-overview?date&shiftPatternId`                                            | `janitorial.view` + building in scope (else 404)                                                           | Each active area as `done`, `under_way`, `unfinished`, `due`, `late` (past `dueAt`), `missed` (30 min after the end), `not_planned` (nobody rostered) or `unknown` (nothing heard from the cleaners), who was rostered, who visited, `sentLater` and open problem counts (#2893)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `POST/PATCH /janitorial/shift-patterns[/{id}]`                                                                 | `janitorial.shifts.manage`                                                                                 | Site with a building in scope (else 403). `HH:MM`; a shift ending before it starts runs past midnight                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `POST/PATCH /janitorial/zones[/{id}]`                                                                          | `janitorial.shifts.manage` + every area in scope                                                           | A zone without areas needs a building in scope at its site. Areas must be at the zone's site (422)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `POST/PATCH /janitorial/shift-assignments[/{id}]`                                                              | `janitorial.shifts.manage` + zone in scope                                                                 | Staff the caller may roster (else 404), also when a cancelled shift is brought back. One scheduled assignment per person, shift and date (409); cancel via `status`; no move to another shift pattern once a clock-in, visit or report is filed on it (409)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `GET /janitorial/me/shift-assignments?from&to`                                                                 | `janitorial.work` + own active staff record                                                                | The caller's own scheduled shifts with zone and areas (default today + 6 days, range ≤ 31); identity comes from the session only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `POST /janitorial/me/visits`                                                                                   | `janitorial.work` + own active staff record                                                                | Body `qrToken`, optional `idempotencyKey` and `scannedAt` (a scan that waited for signal: chooses the shift, at most 12 h old, else 422); server time is the record. 422 for an unsigned or altered code, 403 when the area is not in a zone on a shift that is on now (15 min before start to 30 min after end, Grenada time), 409 for a second open visit at the area                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `GET /janitorial/me/visits`, `POST /janitorial/me/visits/{id}/complete`                                        | `janitorial.work` + own active staff record                                                                | Own visits since local midnight; completing is idempotent; another cleaner's visit is 404                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `POST /janitorial/me/shift-assignments/{id}/clock-in`                                                          | `janitorial.work` + own active staff record                                                                | Clock in on the caller's own scheduled shift (contractor cleaners have no HR employment). Optional `idempotencyKey` and `deviceTime` (evidence only, within a day of server time, else 422). Server time is the record; allowed 15 min before start to 30 after end (Grenada time, else 403). 201 first call, 200 with `duplicate=true` on a repeat; another cleaner's or unknown shift 404; a key reused for another shift 409. No presence proof.                                                                                                                                                                                                                                                                                                                                                                                     |
| `GET /janitorial/areas/{id}/qr`                                                                                | `janitorial.shifts.manage` + area's building in scope                                                      | Signed label value (`v1.<code>.<signature>`) and `/a/<token>` path; the printed area code alone is never accepted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `POST /janitorial/me/problems`, `GET /janitorial/me/problems`                                                  | `janitorial.work` + own active staff record                                                                | Report a problem (area, fixed `category`, text up to 1000); the area must be on the caller's current shift window as for a visit (403), an unknown area is also a 403. The list is the caller's own latest 50                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `POST /janitorial/public/problems`                                                                             | public                                                                                                     | Report through an area's QR label: body `qrToken`, `category`, `description`, `turnstileToken`; no personal data, no reporter stored. Turnstile, 5/minute and 30/hour per address, 10 public reports per area per hour (429); any unusable label is the same 422 (no area enumeration). Answers 202 `{received}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `GET /janitorial/problems?status&buildingId&limit&offset`, `POST /janitorial/problems/{id}/resolve`            | `janitorial.shifts.manage` + building in scope                                                             | Supervisor list (SQL-filtered to granted buildings, newest first) and one-way resolve with an optional note (`resolutionNote`, for supervisors only: a cleaner never gets it); out-of-scope is a 404, a second resolve is 409                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `GET /janitorial/me/photo-upload`                                                                              | `janitorial.work` + own active staff record                                                                | `ready` and the contractor's organisation id (send as `X-Organisation` when uploading `janitorial-photo`); not ready when the contractor has no organisation recorded                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `POST /janitorial/me/visits/{id}/photos`, `POST /janitorial/me/problems/{id}/photos`                           | `janitorial.work` + own record                                                                             | Attach a finished `janitorial-photo` upload owned by the contractor's organisation (at most 5 per record); another cleaner's record 404, no organisation recorded 409 `PHOTO_PROOF_UNAVAILABLE`, an upload storage does not accept 422. A cleaner's problem list shows each photo's id and time, not the image: only the contractor's organisation (`janitorial.photos.read`, through `GET /storage/files/{id}`) and building supervisors (`janitorial.shifts.manage` plus the building in scope through `GET /janitorial/problems/{id}/photos/{photoId}/link`; for a visit, `GET /janitorial/visits/{id}/photos/{photoId}/link` needs `janitorial.visit_photos.open` instead (granted to no role by default) plus the building; no key 403, else 404) open photos                                                                      |

### Approved timestamp/input corrections

CAP create/update and XML import require explicit timezone offsets for supplied
sent/reference/info times. Invalid or mixed offset-free request timestamps return
validation errors before time ordering; historical naive-UTC database output
remains readable. Duplication converts stored timestamps through the UTC public
representation before constructing a new draft.

eRegister creation trims station IDs and rejects blank IDs, offset-free observed
or issued times, and unknown top-level fields. The nested draft `body` remains
an extensible map; read schemas retain historical compatibility. No lifecycle,
permission or database migration is introduced by these validation changes.

Public wxproducts `publishedAt` is a validated timezone-aware timestamp serialized
as UTC with a Z suffix (second precision, matching the shared API serializer).
Security-session `last_used_at` and `expires_at` use the same UTC response format,
including naive-UTC database values. Generated TypeScript fields remain strings
and generated validation schemas carry the date-time constraint.

### CMS editorial feeds — September 29

The single CMS `content` collection and `GET /api/public/content` are retired.
Editorial content lives in bounded collections (`desk-updates`, `stories`,
`questions`, `discover`) plus `weather-now` and `homepage` globals. Anonymous,
published-only feeds: `GET /api/public/home` (every homepage part, each
`{status: "ok", items}` or `{status: "unavailable"}`; `settings` also carries
`sectionCopy` and `exploreReading`, both now always empty (wording and
Plan your week links are no longer edited in the CMS);
`reportNotes` and `livePosts` parts added 30 Sep 2026; articles carry
`relatedLinks` rows `{title, category, url, type, ref, isMain}` (`type` is
`product`, `cap`, `page` or `link`, worked out from the pasted address; GMS builds
its own addresses from `ref`) and a derived
`linkedProduct: {productId, kind, title} | null` from the main product link,
resolved by GMS through `/wxproducts/public/products/{id}`),
`/api/public/articles`,
`/api/public/questions`, `/api/public/quizzes` and `/api/public/signal`. Reports and imagery are
FastAPI data; the homepage reads reports from `/wxproducts/public/products`.
No FastAPI contract changes; the permission catalogue replaces
`cms.article.publish.*` with `cms.publish.*`, `cms.weather-now.note` and
`cms.homepage.manage`.

### CMS editorial links — September 23 (superseded by the feeds above)

CMS `GET /api/public/content` additionally returns nullable `category` selected
from the post's editorial section and `relatedLinks` (empty for older posts).
Each link exposes only `title`, `category` and `url`; internal Payload row IDs
are omitted. Links use existing HTTP/HTTPS destinations, not product revision
lookups. Staff must check the destination's audience access. Existing anonymous
publication filtering remains unchanged; no FastAPI contract changes occur.

### Daily status shift reporting

Daily status uses `shift_code=M|E|N`; legacy `shift_period=AM|PM` remains readable
for compatibility. `GET /api/v1/hr/status-reports/staffing` takes department,
local report date and shift code, returning published/closed roster staff and
approved absence/leave availability. D assignments remain D in both M/E coverage;
M covers arrival and E covers departure/final verification. Schedules never
prove attendance: unconfirmed staffing is `UNCONFIRMED`, and submission requires
confirmation of all personnel entries and operational answers. This report does
not create or approve the employee's attendance record.

Staffing also returns the linked actual attendance ID, arrival/departure and
workflow review status, to readers of the department's attendance
(`timesheet.read.department` over it) and to each person for their own shift;
for anyone else who files the report these four fields are null and they write down
what they observed. M/E coverage references the same D attendance. Where shown, the
times prefill report observations in Grenada local time; the reporter still
confirms personnel status. Report edits never change actual attendance. The
staffing feed omits employee attendance notes and correction reasons.

`POST /api/v1/hr/status-reports/preview-pdf` renders unsaved form values in Python
without storing a report, workflow or signature. The same renderer serves signed
output, including original equipment/remedy and incident-report fields, resolved
employee names, reporter, supervisor and submission timestamp. Creation, editing,
reading, listing and staffing require scoped department access; personnel rows
must belong to that department. Draft details return persisted personnel rows
with resolved names, arrival/departure observations and notes.

Shift exchanges: `POST /api/v1/hr/shift-swaps/preview-pdf` renders an unsaved,
authenticated PDF with resolved department, employee, counterpart and supervisor
names, using the same Python renderer as the immutable signed submission. It does
not persist a request or signature. Codes are limited to 10 characters; reasons
to 1000. Both employees must belong to the request department. Submission always
adds the counterpart as a required first-stage approver, before the department
approval chain; duplicates are removed and the requester cannot co-approve.
Final approval validates published, open roster assignments again, swaps the
employees' shift codes on the stated local start dates, and records before/after
values and the request reference in roster revisions in the same transaction.
Different-date exchanges require each employee to be off on the date they take
over; same-date exchanges swap their work shifts. Approved leave/absence blocks
the exchange. Overlap checks include adjacent overnight shifts;
recorded actual hours and submitted/approved timesheets require an HR correction
before roster reassignment or reversal. Permanent roster-pattern changes are not handled by this dated
temporary-exchange journey. Pending, rejected and returned exchanges leave the
roster intact. Scoped managers can cancel an approved exchange through its action
route or workflow action; reversal refuses closed rosters or later roster edits
instead of overwriting corrections. The signed submission is not rewritten by
approval or cancellation; agreement, recommendation, decisions and dates remain
in the workflow. A returned signed form can be corrected as a draft and re-signed as a new
immutable revision; prior approval cycles and submitted PDFs remain available.

### Recorded HR service facts

Authenticated employment create/read/update, HR profile, and administrator-only
staff setup expose optional `continuous_service_date`, `probation_end_date`,
`probation_completed_date` and `service_details_source`. Unknown facts remain
null. Recorded dates require an HR source; expected probation end does not imply
completion or determine leave/pay eligibility. PATCH validates merged facts and
preserves omitted fields. Supervisors must have active employment and accounts;
self-supervision and reporting cycles are rejected. See
[recorded service facts](../hr/staff-service-facts.md).

### Legacy manual timesheet integrity

The authenticated legacy timesheet create API verifies active employment in the
filing department and self/proxy authorization before any policy write. Policy,
timesheet and entries commit together. Entry dates must be unique shift start
dates within an ordered period; recorded hours are finite, nonnegative, at most
24 per date with two decimal places. Break duration cannot exceed actual hours,
and recorded hours worked must equal actual hours minus break duration.
Catalogue shifts must exist and match any linked roster assignment. Roster links
are restricted to the filing department's published or closed periods; draft and
foreign-department schedules are not treated as approved work. Submitted legacy
drafts revalidate dates, hours and roster employee/date/department/shift links;
department lists enforce organisation and department
scope. These checks do not derive overtime entitlement or pay. New shift
attendance is the primary arrival/departure journey; historical manual periods
retain their existing date range rather than being rewritten into weeks.
Historical reads, summaries and approvals use the timesheet's filing department,
so transferring an employee does not grant the new department access to old
records. Employees retain access to their own records, and explicitly named
reviewers retain access to the current workflow; approvals still require
`timesheet.approve`, rejecting needs `timesheet.review.reject` and returning `timesheet.review.return`
(#3424, D5; cancelling a review finalizes it as a rejection and needs `timesheet.review.reject`; attendance and attendance-correction reviews follow the same keys; a reviewer named on the step being acted on needs none), all with the workflow's stage rules.

Returned leave, absentee, exchange, daily status and parking forms become editable
drafts while their workflow remains `RETURNED`. Resubmission uses the form's
validated submit route and creates a fresh approval cycle; prior workflow logs
remain intact. `workflow_status` on form responses distinguishes a returned draft.
Signed corrections require renewed consent and append an immutable document with
`revision` and `supersedes_document_id`. `signed_document_id` resolves to the latest
revision; every earlier document keeps its original ID, PDF, snapshot and access
checks, and remains in the signed-document history. Same-submission replay cannot
append a duplicate revision. Apply `signed20260928` after `reversal20260928`.

Cancelling approved leave through the scoped workflow or legacy action route
appends one `CANCELLATION_REVERSAL` for the exact recorded `APPROVAL_DEBIT`, rather
than recalculating from mutable form values. Pending cancellation posts no credit;
retry cannot duplicate the reversal. No opening balance, entitlement or pay rule
is inferred. The reversal migration is `reversal20260928`, after `staff20260928`.

### Parking applications

Authenticated parking applications support `POST /hr/parking-permits/preview-pdf`,
reporter-owned `PATCH /hr/parking-permits/{id}` draft edits and
`POST /hr/parking-permits/{id}/submit` with fresh signature consent. Python renders
the supplied Vehicle Pass fields and original security conditions for both draft
previews and signed evidence. Previews save no rows and use `private, no-store`.
The employee must belong to the filing department; proxy filing uses the existing
employee scope. Other actions need an explanation on submission; registration,
insurance date order and issuance validity are validated.

Personal lists include the employee's applications and applications filed by the
reporter; department lists and decal issuance require active organisation and
department scope. `POST /hr/parking-permits/{id}/issue` requires an approved
application and approved linked workflow. Identical issuance retries preserve
the issuer and date; changed issuance is rejected, with renewal/replacement filed
as a new application. Issuance does not rewrite the original signed evidence.

Roster writes and CSV/grid imports enforce the filing department scope and employee membership. They preserve assignment IDs and protect actual attendance and legacy recorded/submitted/approved timesheets. Catalogue and assignment locks serialize timing edits with first punches. Attendance history reads use the recorded filing department after transfers; unchanged terminal reviews reopen as a fresh cycle, retaining prior steps. Generic workflow submission cannot bypass the attendance submit route.

Signed document history also uses the original filing department after an employee transfer. Department read/manage grants do not expose the former department's documents to the new department; SELF-only and expired grants cannot read another employee's history. Existing owner access remains available. The colleague of a shift exchange reads the signed copies that name them, whoever a later version names.

### Explicit CMS access

`PATCH /api/v1/auth/users/{user_id}` accepts `cms_access` (`none`, `writer`,
`publisher`); only superusers may set it, including when the caller otherwise
has `user.manage`. User responses expose the stored level. The same route takes
`cms_signal_access`, the grant for Grenada Signal, with the same values and the
same rules. A CMS account needs one of the two, and each gives only the editorial
keys of its own office. While Signal's content is switched off (release switch
`cms-signal`), its grant gives no key and no sign-in, and setting it to `writer`
or `publisher` is refused with 409 `cms_signal_off`; `none` is always accepted.
Public registration
and self-service profile updates cannot grant CMS access.

`GET /api/v1/auth/apps/{app}/me` returns live app-scoped identity and, for CMS,
editorial permission keys. It requires a bearer token for the named app and
rechecks admission. CMS handoff and session exchange require an active,
account with a usable sign-in method and an explicit grant (or a system
administrator). Email verification is not required. CMS tokens cannot access
staff APIs.
Access changes revoke CMS sessions; already-issued tokens read current grants.
The additive `cmsaccess20261007` migration defaults existing users to `none`;
system administrators retain full CMS access. `signalcmsaccess20270122` does the
same for `cms_signal_access`.

### Administrator-mediated account activation

- `POST /api/v1/auth/onboarding/accounts` (`authCreateOnboardingAccount`): holder of `user.onboarding_accounts.create` (a superuser holds it; a non-superuser needs an MFA session) creates an active, staff-approved account with an unusable random password and password setup pending; no roles or CMS grants are assigned. Existing email/username conflicts return 409.
- `GET /api/v1/auth/onboarding/{user_id}` (`authGetOnboardingStatus`): holder of `user.onboarding.read` (a superuser holds it) receives email/activation state and typed GMS Admin/CMS blockers. This is app admission, not HR workflow readiness.
- `POST /api/v1/auth/onboarding/{user_id}/activation` (`authIssueActivation`): superuser only (not delegable: the link lets its holder set the account's password), with an enrolled authenticator, an MFA session and a fresh step-up on the console or GMS portal session (403 `step_up_required`); requires explicit `identity_confirmed: true`; returns a private URL and expiry once with `Cache-Control: no-store`. The URL uses a fragment so its secret is not sent in page requests. Valid for 30 minutes; replacement invalidates earlier links.
- `POST /api/v1/auth/onboarding/{user_id}/admin-activate` (`authAdminActivateAccount`): superuser only (not delegable), with an enrolled authenticator, an MFA session and a fresh step-up as for issue, vouches for an existing active, non-superuser account (also one with `email_verification_required` true). Body `{reason, expected_email}` (reason 10 to 500 characters; `expected_email` must equal the account's address or the call is refused with 409, and it is stored in the audit entry). Clears `email_verification_required` and writes the `account_activation`/`activated` audit entry (actor, reason, `admin_override`), so `require_verified_or_admin_activated` passes (staff role, owner/admin membership); `email_verified_at` stays empty and the deposit and organiser-request gate (`require_verified_email`) still refuses. Idempotent (a repeat writes an `admin_activate_noop` audit entry); returns the onboarding status (`admin_activated`). 409 for inactive or superuser targets.
- `POST /api/v1/auth/onboarding/{user_id}/resend-verification` (`authAdminResendVerification`): holder of `user.verification.resend` (a superuser holds it and keeps the authenticator and MFA-session rule), same body; rate limited (5/minute). Sends the existing verification email again and answers `{delivered, message}` (`delivered: false` when mail is unconfigured or fails); audited as `resend_sent` / `resend_failed`.
- `DELETE /api/v1/auth/onboarding/{user_id}/activation` (`authRevokeActivation`): holder of `user.activation.revoke` (a superuser holds it) revokes outstanding links.
- `PATCH /api/v1/auth/users/{user_id}` (`authUpdateUser`): `cms_access` needs `cms.access.assign` (elevated: MFA session and a fresh step-up). Deactivation, reactivation, email, password, username and `is_superuser` stay superuser-only. The onboarding and CMS keys are granted to no default role (#3424 slice 2).
- `POST /api/v1/auth/onboarding/{user_id}/sign-in-setup` (`authIssueSignInSetup`): holder of `user.sign_in_setup.issue` in scope (or a superuser) with an MFA-verified session (`get_current_mfa_sign_in_setup_issuer`, enforced in every environment). A superuser also needs a fresh step-up on the console or GMS portal session (403 `step_up_required`); a delegated holder is not asked. Requires `identity_confirmed: true`; returns the same private-fragment URL shape (`/activate#token=`) and expiry once with `Cache-Control: no-store`. Valid for 24 hours, one use, replaces earlier sign-in links. Body `{identity_confirmed, reason?}`: a reason is required unless the email is unverified or password setup is pending, and must be 3 to 500 characters, or at least 10 when the email is verified (422 otherwise; 400 when identity is not confirmed). It is stored in the audit row as a sensitive field, so readers without `audit.view_sensitive` see it masked. Anyone privileged, holding `user.manage` or a department-manager-or-above role, or holding a permission the caller lacks, is refused (403) unless the caller is a superuser, as is a privileged account without an authenticator. A courtesy notice without the link goes to the address on file on issue and on completion. Out-of-scope and unknown ids return 404; the caller's own account, owners (unless the caller is a superuser), and inactive or ended-employment accounts are refused (403/409); 429 when the per-administrator (20 per hour) or per-account (5 per hour) limit is reached. Counters read the `sign_in_setup`/`issued` audit rows. Never verifies email, changes `email_verification_required`, grants roles or app access, or reveals the password to the administrator.
- `DELETE /api/v1/auth/onboarding/{user_id}/sign-in-setup` (`authRevokeSignInSetup`): same caller rule; cancels outstanding sign-in setup links (404 outside scope).
- `POST /api/v1/auth/onboarding/staff-invitation` (`authReadStaffInvitation`): public, 20 a minute, `no-store`; takes the token of the invitation email and returns `organisation_name`, `department_name`, `job`, `invited_by` and `email`. Read-only: it spends nothing and signs nobody in. One 400 for an unknown, ended or withdrawn invitation.
- `POST /api/v1/auth/onboarding/activate` (`authConfirmActivation`): public, rate-limited; takes the one-use token and a 12–128 character password (at least 15 for a sign-in setup link; a shorter one is a 422 and the link stays usable). Accepts both administrator activation links (`staff_activation`, 30 minutes) and sign-in setup links (`sign_in_setup`, 24 hours), dispatching on the challenge purpose. Requires an active eligible target and an issuer who is still an active superuser (activation) or an issuer still holding the scope and eligibility checks (sign-in setup), unchanged email and credentials. Atomically consumes proof, sets password, clears password setup (and, for activation, the email requirement), revokes sessions and outstanding challenges. Sign-in setup confirmation also revokes Google identities, remembered devices and API keys the account created (the squatting-retirement clean-up, #984), and keeps the authenticator and recovery codes. Does not verify email, approve pending staff, grant roles, change CMS access or reset MFA.

Activation is limited to incomplete or unverified non-superuser accounts. Established verified accounts use the existing recovery process. Issuance, revocation and completion are audited under `account`; links and passwords are excluded from history. No new database migration is required: challenges, account flags and audit storage already exist.

### HR onboarding readiness

`StaffSetup` adds `account_active` and `staff_approval_ready`. `mailbox_ready` is persisted on the staff credential and defaults to unconfirmed for existing records; it is never inferred from account activity. `StaffInput.mailbox_ready` may be omitted or null to preserve the recorded value. HR setup saves never modify account activity, password/email requirements or sessions. Staff approval accepts verified email or completed, audited administrator-issued activation while retaining active membership/grade requirements and ordinary staff-only grants.

### Privileged MFA session evidence

Session responses add optional `session.mfa_verified_at`, preserving compatibility while distinguishing an actual factor challenge from `totp_enabled` enrolment. Account security adds `privileged_mfa_required`, `privileged_mfa_enforced` and `authenticator_storage_ready`; active security sessions expose optional MFA timestamps without secrets. In enforce mode, privileged staff requests and GMS Admin/CMS admission return 403 until encrypted enrolment and a live session challenge are present. Account security/enrolment, recovery and logout remain available. See [rollout and recovery](../operations/privileged-mfa.md).

`AppPhoneCodeVerify` adds optional `totp_code` for enrolled authenticators/recovery codes. Email and phone challenges remain locked until factor verification succeeds and are consumed in that transaction; a missing factor keeps the valid primary code available for the MFA prompt. Failed-factor attempts use the existing account lockout.

Target onboarding app status adds `mfa_enrolment` when enforce mode requires an encrypted enabled factor, and `requires_mfa_sign_in` to distinguish account prerequisites from a future session challenge. Enrolment can make an account ready to sign in; it never declares a target session authenticated. Explicit account `reauth=1` renders a fresh sign-in challenge while preserving the validated return destination.

### HR organisation setup

`POST /hr/organisations` registers an employer identity (permanent ID, unique code,
display name); `PATCH /hr/organisations/{organisation_id}` changes only its name.
Registration needs `hr.organisations.create` and the rename `hr.organisations.update` (elevated global keys; superusers hold every global key, no default role holds either, a non-superuser holder needs an MFA session; #3424). `hr.organisations.update` also opens that organisation's change history (`GET /audit/organisation/{id}`, two-step session for a holder); a holder acts only in organisations where the key is held at ALL scope. Both are audited. Registration does not assign accounts,
activate an app, or grant permissions. Existing organisation IDs remain stable.

HR Setup selects an accessible organisation before loading its departments,
staff, grades and notification settings. Staff, grade and policy setup queries
accept optional `organisation_id`; legacy omitted context remains superuser-only.
`StaffSetup.organisation_id` reports employment ownership, or an initial credential
department if employment has not yet been recorded. `StaffInput.organisation_id`
is optional for compatibility but, when supplied, must match the saved department.

`GET /hr/org/staff` adds optional `employment_status` to each row. Its value is
null when no employment is recorded. The read still requires organisation-wide
`hr.staff.read`.

`StaffSetup.version` (optional in the schema, so that a client newer than the API still reads the rows; the server always fills it) is an opaque short hash of the stored state the two HR Setup forms can
change: of the employment its department, grade, employee number, type, start, continuous
service, probation and source facts and supervisor, of the credential `mailbox_ready`; not
status, approval or roles. `StaffInput.expected_version` (`PUT /hr/setup/staff/{user_id}`) and
`StaffAddInput.expected_version` (`POST /hr/org/staff`) are optional: when given and the stored
state is another one, the answer is 409 ("Somebody changed this person after the page was
read…") with nothing written, no role ended and no mail sent. The check runs after the
permission checks (a caller without the right gets 403, never the 409), under the lock on the
person, on rows read fresh. Without it nothing changes. `StaffSetup.grade_id` counts a grade only
in its own department: the employment's grade when it belongs to the employment's department,
else the credential's when it belongs to it, else empty.

`StaffAddInput.organisation_wide_role_ids` (optional, ADR-0055) names the `role_ids` that the
page showed with `wider_than_department` for the chosen job. A superuser only, with the
`job-roles` switch on; a role that the ready-made list of that job does not mark is a 409 and
nothing is written. Left out, each role works in the department, as before.

The job roles plan returns a short `revision`. Confirmation requires it as
`revision`, and Add Staff accepts it as `suggestions_revision`.
Add Staff can also send `suggested_role_ids` from among the selected roles.
Only those IDs record that a role came with the job, and they need the
revision. A changed review returns 409 before any grant or staff change.
A save without both adds the person as before. The job list also returns a `revision`
per job. An optional `revision` on a list save returns 409 if that list
changed before the save.

`unassigned=true` on staff setup returns eligible accounts with neither employment
nor staff credentials and cannot be combined with `organisation_id`. Assigning
such an account requires an explicitly chosen department; email domains and
subdomains never establish employer membership. Grade and HR policy reads filter
in SQL before returning data. Shift definitions remain shared reference data;
roster ownership and authorisation still belong to each department.

The effective-access projection adds optional `all_scope_permission_keys` for
controls requiring organisation-wide authority, and `global_permission_keys` for
preserved unscoped legacy authority. A flattened `permission_keys` entry alone
does not prove either scope. Shared roster references require superuser or global
authority; an organisation-wide grant is insufficient. Neither field
overrides the employer and object checks on organisation-owned endpoints. Missing
projection fields keep shared editing disabled. Grade creation/update reports
HTTP 409 for a conflicting department grade definition instead of surfacing a
raw constraint error.

## NHC guidance workspace and reviewed GMS content

`/wxproducts/nhc` in gaa-admin is an NHC collection/viewing workspace. The four
families are tropical development, active cyclones, marine and aviation/reconnaissance.
The outlook and existing hazard bulletin editors live at `/wxproducts/alerts`;
`/wxproducts/bulletins` and the old NHC `?view=editor` URL redirect there. NHC
Products has no authoring link. Authors choose exact source editions inside Alerts.

The authenticated FastAPI interfaces are:

| Method and path (`/api/v1` prefix)       | Contract                                                                                                      |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `GET /wxwatch/nhc/editions`              | `NhcPage`; family/product/storm/UTC dates, latest or collected history, offset/limit                          |
| `GET /wxwatch/nhc/editions/{edition_id}` | `NhcContent`; preserved text, decoded metadata, verified assets                                               |
| `POST /wxwatch/nhc/pulls`                | `NhcPullRequest` → `202 NhcJob`; selected families, one coalesced pull per archive                            |
| `GET /wxwatch/nhc/jobs/{job_id}`         | Durable queued/running/success/partial/failed state and per-product outcomes                                  |
| `POST /wxwatch/nhc/points`               | `NhcPointRequest` → `202 NhcJob`; selected grid, native-cell coordinates, distance, units and source validity |
| `POST /wxwatch/nhc/prefill`              | `NhcPrefillRequest` → `NhcPrefill`; exact editions, optional marine zone/period, proposals only               |
| `GET /wxwatch/nhc/source-checks`         | Repeated `edition_ids`; flags a newer edition without modifying content                                       |

Reads use existing staff archive access. Pulls and points require authority for at
least one of outlook/cyclone/marine; prefills require authority for the requested
kind. Existing draft/publish/withdraw policy, CSRF and explicit preview review stay
in force. Assets use the existing authenticated `/wxwatch/assets/{asset_id}` route,
which verifies local checksums before serving originals or derived data.

`NhcEdition` distinguishes issuance, header issuance, observation/analysis,
forecast validity, first receipt and collection checks. Unknown times stay null.
Corrections retain distinct edition identities; failed pulls preserve successful
source bytes and their timestamps. History includes only locally collected editions.
Decoded content/result maps intentionally preserve varying official decoder metadata
and per-product outcomes; measurements are not inferred from graphical pixels.

Optional `ProductGuidance` accompanies the existing scalar values on authored
writes, previews and saved drafts/revisions. It contains exact checksum-bearing
source references, typed facts, stable GMS system UUIDs, parent/embedded relationships,
local assessments and selected graphics/captions. A relationship or cross-edition
system link requires explicit forecaster confirmation. Quantities retain units,
ranges, qualifiers and source passages; observations, analyses and forecasts have
distinct record types and optional reference/validity times. Source facts remain
in WxWatch; reviewed content is snapshotted in WxProducts without cross-database
foreign keys. Source-update checks flag changes without rewriting drafts or issues.

FastAPI composes compatible public scalar summaries. Structured outlook probabilities
are rendered beside their own system and suppress the older bulletin-wide pair;
legacy records retain their original scalar interpretation. Regional marine source
prefills require a GMS local assessment before publication. The live and saved PDF
paths use the same immutable guidance snapshot and verified source graphics.

The separate `nhc-worker` ARQ process drains persisted operator requests on
`grenmet:nhc`; its dispatcher schedule does not initiate collection. There is no
NHC collection schedule, historical backfill, AI extraction, automatic publication
or CAP generation. `gms-ingest` retains its file lock, conditional requests and
size/discovery limits. Durable leases recover interrupted work (up to three claims).
The API mounts the NHC archive read-only; this worker alone gets write access.
Run the WxWatch `0007` migration before using these interfaces.

Grid-prefill requests may supply `point_job_ids` from successfully completed point
jobs for their selected editions. Supported NDFD wind speed/direction, gust and wave
height records become forecast facts with typed `GuidanceGridSample` evidence:
requested/native coordinates, distance, parameter, source value/units, GRIB data and
validity date/time, step range, job ID and record index. Unsupported hazard codes stay
in the viewer. Save/preview validate this evidence against the persisted worker
result. Reviewed values may be edited while native sample evidence stays unchanged;
no interpolated values or automatic regional-to-local scalar inference is made.

GRIB `dataDate`/`dataTime` identify reference cycles, not publication time. Grid edition issuance stays unknown unless explicitly advertised; available forecast validity timestamps are retained separately and native records preserve their exact validity and step range.

## Organisation uploads (F8)

Images for an organisation (Events organiser logo, listing image) go straight to
object storage. Send `X-Barrels-Organisation` (active member of any role) with an
account token or an app-scoped token for the same app.

| Call                                  | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /storage/uploads`               | `{app, purpose, content_type, size_bytes}`; purposes `organiser-logo` (2 MB) and `listing-image` (5 MB), JPEG/PNG/WebP only (422 otherwise); returns `{id, method: "PUT", url, headers, expires_at, max_bytes}`. The presigned PUT expires in 15 minutes and signs the content type and exact size. 503 `Uploads are not configured` without storage settings                                                                                                                                                                         |
| `POST /storage/uploads/{id}/complete` | Checks the object (HEAD) matches the declared type and size, then marks it complete. 409 until the object exists or after the link expires; 422 (object deleted) on a mismatch; repeatable                                                                                                                                                                                                                                                                                                                                            |
| `GET /storage/files/{id}`             | `{url, expires_in}`: a 5-minute presigned GET for a completed file of the caller's organisation. Other organisations, pending files and unknown ids are all 404. A purpose a platform product owns carries a read key (`Purpose.read_key`: `opslog-photo` needs `opslog.entries.read`, `incident-photo` needs `incidents.incidents.read`), and a member without it gets the same 404, so a member who lost the key cannot fetch a photo whose id they saw earlier. Events and Bookings purposes have no read key and behave as before |
| `GET /storage/public/{id}`            | No sign-in. 307 to a 5-minute presigned GET with `Cache-Control: public, max-age=120`, only for completed files of public purposes (logo, listing image); 404 otherwise                                                                                                                                                                                                                                                                                                                                                               |

Limits per signed-in account, not per address (#2346; web hosts call the API
server-side, so their visitors share one address): starting an upload 30 a minute,
completing one 30 a minute, `GET /storage/files/{id}` 120 a minute, and
`GET /wxwatch/images/{path}` 600 a minute (each over all ids or paths), 429 with the
limiter's `{"error"}` body after that. Each upload's declared `size_bytes` also counts
against a daily byte budget per account (`STORAGE_UPLOAD_DAILY_BYTES_PER_ACCOUNT`,
default 1 GiB per UTC day): an upload that would pass it answers 429 with
`code: "UPLOAD_DAILY_LIMIT"` and is not counted. Bytes reserved by an upload that is
never sent still count. The budget and the limits fail open when Redis is down.

Events stores the resulting file ids: `ListingUpsert.image_file_id`,
`PUT /events/manage/organiser/logo` (`{file_id}`, null clears), returned as
`ListingCard.image_file_id` and `OrganiserPublic.logo_file_id`. A new id must be a
completed upload of that organiser's organisation and purpose, else 409.

Brand (#1622): `PATCH /events/manage/organiser` takes `brand_color` (`#rrggbb`, null or blank clears; returned as `OrganiserPublic.brand_color`). Booking profiles take `brand_color` and `logo_file_id` (a completed `booking-logo` upload of the business, else 409) on `PUT /bookings/org/profile`; left out keeps the stored value. Booking and event mail use both. Without a colour, or with one too pale for white text, mail uses the Barrels blue; see `docs/email-design.md`.

Public links (#1623): `PATCH /events/manage/organiser` also takes `website_url` (https only), `public_email`, `public_phone` (stored E.164), `whatsapp` (stored as digits for `wa.me`) and `instagram`, `facebook`, `tiktok` (a handle or an https profile address on that network's host, stored as the handle; a Facebook `profile.php?id=` address stores the numeric id). Null or blank clears a link; any other scheme, host or shape is 422. The activity row lists changed field names only. Every `OrganiserPublic` (including `GET /events/organisers/{slug}`) returns the seven fields, null when unset. Paid ticket receipts and event reminders show "Contact the organiser" with the public email or phone when set.

## Own profile (account app checklist)

`GET` and `PATCH /api/v1/auth/users/me/profile` (`AccountProfilePublic`, `AccountProfileUpdate`) are the signed-in person's own name, email and phone number, for the account app's "Finish your profile" checklist. Like the photo `/me` routes they accept an account token or a session of the account app (`OwnAccountUser`); other apps' tokens get 401. `PATCH /auth/users/me` also accepts the account app's session since #2300, with the privileged-MFA gate applied to it.

`DELETE /api/v1/auth/users/me` anonymises the account (the row stays). Business contact records are the businesses' own (#2007, owner decision 29 Nov 2026): they are unlinked and keep a pseudonymous `former_user_id`, so a later erasure request still reaches them. An optional body `UserDeleteMe` (a named schema; `requestBody` is not required, default `{erase_business_contacts: false}`) with `erase_business_contacts: true` erases every business contact of the person now as well. Without a body nothing changes from before. While the daily reminders are being written, this route and `DELETE /api/v1/auth/users/{user_id}` can answer 503 with `Retry-After`: nothing was deleted, try again.

| Call                           | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /auth/users/me/profile`   | `{email, first_name, last_name, name_is_placeholder, phone, title, middle_name, address, preferred_name, onboarding_skipped}`. `preferred_name` is what the account app greets the person by, or null; `onboarding_skipped` is true once the person skipped the profile set-up (any device) (#3427). `address` is the person's own postal address in Grenada, `{line_1, line_2, town, parish}` (`parish` is `SAINT_GEORGE`, `SAINT_ANDREW`, `SAINT_DAVID`, `SAINT_JOHN`, `SAINT_MARK`, `SAINT_PATRICK`, `CARRIACOU` or `PETITE_MARTINIQUE`; `line_2` may be null), or null; the country is always Grenada and is not sent (#3427). `name_is_placeholder` is true while the first name is blank, or is the stand-in a nameless sign-up stores (the part of the email before the @, compared without case) with no last name; any other first name counts as a name, with or without a last name. `phone` is the contact number in E.164, or null. `date_of_birth` is the person's own date or null, `kid_safe_defaults` is true with no date or under 13 in Grenada time (apps read it, never the date), and `date_of_birth_ever_set` is the marker that a date was once set (#3425)                                                                                                                                                                                                                                                                                                                                                             |
| `PATCH /auth/users/me/profile` | Any of `first_name` (1 to 100 characters after trimming; 422 when empty or null), `last_name` (up to 100; blank or null stores an empty last name, so a one-word name is allowed), `title` (`MR`, `MRS`, `MS`, `MISS` or `DR`, the HR profile's enum; other values 422; null clears it) and `middle_name` (up to 100 characters; blank or null clears it, #2732) `phone`, `preferred_name` (up to 100 characters; blank or null clears it) and `onboarding_skipped` (true records the skip, false undoes it; null leaves it, #3427); control and invisible characters are removed from names. A field left out is not changed; any other field is refused (422, `additionalProperties: false`). A value that is not text is a 422. `phone` is normalised to E.164 (spaces, dots, dashes and brackets removed, `00` read as `+`; 422 with a sentence for the person otherwise) and a blank or null value removes it. `date_of_birth` (a real date, not future, 1900 or later; null removes it): once set it can only move later, and an earlier date or a re-add after removal is 403 (#3425). `address` (`{line_1, line_2, town, parish}`: `line_1` and `town` required, up to 255 and 100 characters after cleaning, `line_2` optional up to 255, `parish` one of the eight values above, no other key; saved as a whole, null removes it; 422 otherwise; a deleted account is 409; only the person reads it back, and the audit row says `added`, `changed` or `removed` with no address text) (#3427). At most 10 a minute per account (429) |

`phone` is `user.contact_phone`, the one phone number of the person (#2732): `GET` and `PATCH /hr/profile/me` read and write the same value (`identity.phone`, and `profile.phone` on the PATCH; a Grenadian local form such as `440 1234` or `473 440 1234`, or a valid E.164 number, is saved as E.164 to the account number; any other text is accepted and kept as typed in the legacy `user_profile.phone` (no new refusal; the 30-character limit is unchanged) and `identity.phone` shows it only while the account has no number). `title` and `middle_name` are the user's own name fields, the same ones the HR profile reads. A contact detail the person typed. It is not unique (two accounts may hold the same number, so there is no conflict answer), never verified, and nothing is sent. It is separate from the sign-in number (`phone_e164`, `phone_verified_at`), which these routes never read or write. Account deletion clears it.

## Profile photos (#1303)

The `/me` routes accept an account token or a session of the account app
(`account.barrels.gd`, ADR-0057; `OwnAccountUser` in `src/dependencies.py`);
every other route refuses app sessions.

A Barrels account's own photo, stored in `public.user_image` (one per person)
as 64, 256 and 512 pixel square WebP images. The person uploads and replaces it,
with no approval step. Everyone who shares an organisation with them sees it:
an active membership of the same active platform organisation, or active
employment in the same HR organisation.

| Call                                                  | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /profile-images/me`                              | `{user_id, version, updated_at, sizes}`; 404 without a photo                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `PUT /profile-images/me`                              | The image itself as the request body, `Content-Type` `image/jpeg`, `image/png` or `image/webp` (415 otherwise; the real format is read from the bytes, so the generated client's fixed `image/jpeg` works for all three). Up to 5 MB, refused (413) as soon as the declared or streamed size passes it, never buffered. At least 32 pixels a side and at most 16 megapixels (422 otherwise, with the reason). At most 10 uploads a minute per person (429). Turned upright, cropped square, stored as WebP with no metadata (no EXIF or GPS location). Replaces and deletes the previous photo; `version` changes. 503 without storage settings |
| `DELETE /profile-images/me`                           | 204; 404 without a photo                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `GET /profile-images/me/image?size=64\|256\|512`      | Your own photo: 307 to a 5-minute presigned GET (same caching as below); 404 without one. For the account app, whose sessions cannot read other people's photos                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `GET /profile-images/org/{user_id}?size=64\|256\|512` | 307 to a 5-minute presigned GET, `Cache-Control: private, max-age=240`, `Vary: Authorization, Cookie` (default size 256; others 422). The person, superusers and people sharing an organisation only; a hidden photo and a missing one are the same 404 (cached privately for 60 s), so show initials                                                                                                                                                                                                                                                                                                                                           |
| `DELETE /profile-images/org/{user_id}`                | Removes an unsuitable photo: `hr.profile_photo.remove` over the person (or superuser), never your own (use `/me`). 403 otherwise. Recorded as `profile_image` in the person's employee history                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

Errors 413, 415, 422 and 503 carry the usual `{detail}` body. The upload body is
the named `BinaryFile` schema (the OpenAPI build names every inline binary
request body), so the client sends a `Blob` or `File`.

`ProfileIdentityPublic.avatar_url` (HR profile) is the same-origin link
`/api/v1/profile-images/org/{user_id}?size=256&v=<version>`, or null. Deleting
an account deletes its photo row (`ON DELETE CASCADE`) and its stored files.

## Outbound webhooks (PF6, ADR-0029)

`/webhooks-out/org/*` (one organisation key per action, held implicitly by owners and
admins, in an organisation entitled to `webhooks`):
`POST`/`GET /endpoints`, `PATCH`/`DELETE /endpoints/{endpoint_id}`,
`POST .../rotate-secret`, `POST .../test`, `GET .../deliveries` and
`GET /event-types`; holders of `webhooks.admin.read` and `webhooks.admin.disable` (every superuser) also get
`GET /webhooks-out/admin/endpoints` and `POST .../{endpoint_id}/disable`. The signing secret (`whsec_...`) appears only in
the create and rotate responses. Receivers get `POST` JSON
`{id, type, created_at, organisation_id, data}` with `Barrels-Signature:
t=<unix>,v1=<hex HMAC-SHA256 of "t.body">`, `Barrels-Event-Id` and
`Barrels-Event-Type`; answer 2xx within 10 seconds. Redirects are not followed, 410
disables the endpoint, other failures retry (1 minute doubling to 1 hour, 5 attempts)
and 15 failed attempts in a row disable it. Verify the timestamp (reject beyond five
minutes) to stop replays. Adding an event type or a data field is additive.

- **Verified email for money and power** (ADR-0018): `POST /bookings/public/{slug}/bookings` stays anonymous, but a caller who sends a valid sign-in bearer and books a service with a deposit gets 403 `email_verification_required: ...` until the account has verified its email (guests and no-deposit bookings are not gated; a bad token is treated as a guest). The same 403 code answers accepting or being promoted to an organisation admin or owner role, and assigning a staff role. Sign-in and browsing never need verification.

- The deposit gate above is advisory until a host forwards the session: a missing, invalid, app-scoped or activation-pending token is treated as a guest, and the public booking site sends no bearer today. `organisations.service.add_member` also refuses OWNER and ADMIN for an unverified account (403, same code).

## eRegister WIS2 publish gate (ADR-0032)

`POST /api/v1/eregister/observations/{id}/publish` now passes the station-hour
publish gate before queueing. It returns 409 when the station schedule gives
the hour to the automatic source (SURFACE), when the station is not in the
registry, or when another observation already holds the hour. A WIS2 file is
never queued twice, so `resend` no longer repeats a queued or sent publish. The
request and response shapes are unchanged; the optional request body is accepted and ignored.

## Ticketing: Scanner (ADR-0060, renamed #2851)

Retired `/api/v1/printix/*` paths remain as hidden aliases (not in OpenAPI) that run the same handlers and answer with `Deprecation: true`, `Sunset: Wed, 30 Jun 2027 00:00:00 GMT` and a `Link` to the successor. They are removed in the schema-move cleanup (slice 7), after two releases and 14 days with no `/printix` traffic.

Four route zones, all under `/api/v1/ticketing/`.

- **`admin/*`** (superuser with an enrolled authenticator and an MFA session, plus
  `ticketing.manage`): create and close events (`POST /events`, `POST /events/{id}/close`),
  the event summary (`GET /events/{id}/summary`), the ticket import
  (`POST /events/{id}/tickets/import`, multipart CSV with a `number` column and an
  optional `barcode` column; `dry_run` defaults to true and reports every problem with
  its line; an apply with any problem writes nothing and reports `applied: false`),
  tickets (`GET /events/{id}/tickets` with `status`, `admitted`, `page` and `size`, and
  `total`; `POST /tickets/{id}/void` and `/unvoid`), and gate pairings
  (`POST /events/{id}/pairings` returns the one-time `secret`; `GET /events/{id}/pairings`
  never returns a secret; `POST /pairings/{id}/revoke`). Barcode values are never returned.
  Onboarding (added 17 Nov 2026, #1554), same gate, all audited with a required `reason`
  (10 to 500 characters): `GET /organisations/{id}/members` lists active members with `access`
  (`none`, `gate_lead`, `organiser`), `full_access` (owner or admin) and `can_sign_in`, plus
  `entitled`; `PUT /organisations/{id}/members/{membership_id}/access` with `{access, reason}`
  sets the member's Scanner bundle and gives or removes the `ticketing-member` sign-in role in one
  transaction (removed only when no other Scanner access remains, ending their Scanner sessions;
  owners and admins take no bundle, any value gives them sign-in only and `none` is 409);
  `POST /organisations/{id}/members` with `{email|user_id, access, reason}` adds an existing
  account as a member with that access. 409 when the organisation lacks `printix` or the person
  is already a member; 404 when there is no account for the email. Superuser-made grants have no
  granter (`granted_by` NULL). Guide: `docs/operations/printix-onboarding.md`.
- **`org/*`** (organiser access, ADR-0060 organiser amendment; ADR-0025 zone `org`): an
  organisation member signed in to the `printix` app, with `X-Barrels-Organisation` set,
  holding `ticketing.events.manage` or `ticketing.gates.manage` (either admits a read), an enrolled
  authenticator and a session that passed it (checked on every call, whatever
  `AUTH_PRIVILEGED_MFA_MODE` says). Reads: `GET /org/events` (paginated, the
  organisation's events only, newest date first) and `GET /org/events/{id}/summary` (the admin
  summary). Another organisation's event, or one with no organisation, is 404. No superuser
  bypass: a superuser without membership is 404. A non-member is 404, a member without a key
  is 403, an account or other-app session is refused (403 and 401). The admin list
  Writes (slices 4 and 5, all with the authenticator step and a per-user limit of 30 a minute;
  reads 120 a minute): `ticketing.events.manage` makes `POST /org/events` (the organisation is the
  caller's, never the body's), `POST /org/events/{id}/close`, `POST /org/events/{id}/tickets/import`
  (multipart CSV; `dry_run` defaults to true and writes nothing; the report carries
  `short_barcodes` (under 12 characters) and `barcode_equals_number`, for the offline warning),
  `GET /org/events/{id}/tickets`, and `POST /org/tickets/{id}/void` and `/unvoid`.
  `ticketing.gates.manage` makes gate QR codes: `POST /org/events/{id}/pairings` (201, the `secret`
  once; expiry defaults to six hours after close; `allow_typed_numbers` defaults to false),
  `GET /org/events/{id}/pairings` (never a secret) and `POST /org/pairings/{id}/revoke`. A gate
  lead holds only the gate key. Every event, ticket and pairing is looked up through its event's
  organisation in SQL: another organisation's record, or one with no organisation, is 404.
  Writes record the organiser as the audit actor.
  Dashboard reads (#1555; either key, reads limit, `Cache-Control: no-store`, never a barcode):
  `GET /org/events/{id}/analytics` (arrivals per five minutes on the America/Grenada clock, entry
  rate over the last ten minutes, busiest five and fifteen minutes, per-gate admitted, refused,
  typed share and last scan time with one entry per gate phone, refusals by reason, offline
  syncs and conflicts, totals and no-show rate), `GET /org/events/{id}/scans` (newest first,
  `page`, `size` 1 to 100, default 20; each item has time, gate, printed number or null, outcome,
  typed, offline) and `GET /org/events/{id}/scans/export` (`text/csv` stream of every scan,
  oldest first, printed numbers only, cells that start with `=`, `+`, `-` or `@` get a leading
  apostrophe, also after leading spaces; ends with the line `# end,<rows> rows` (a completeness check: the organiser screen verifies it and saves the file without it); read in batches of 5,000, each on a database session of its own that is closed before the batch is sent, so a slow download holds no connection (#2700); every scan in the log when the download began appears exactly once, and a scan logged meanwhile appears only if it sorts after the last row read; 60 s database timeout a batch and 600 s for the whole download, also when the client has stopped reading, after which the file is cut short with no end line; 413 above 200,000 scans; its own limit of 6 a minute and at most 2 downloads open at once per organiser, a third is 429; when Redis is down the cap is counted per API process instead of lifted). For events too large to stream within the edge's 100 s and 120 s limits (#3061), `POST /org/events/{id}/scans/exports` (202, `TicketingScanExportPublic`, same key and `exports` bucket) queues a worker job and `GET /org/events/{id}/scans/exports/{export_id}` reports `queued`, `building`, `ready`, `failed` (`failure`: `incomplete`, `storage`, `interrupted`, `unexpected`) or `expired`; `ready` carries `download_url`, a presigned link that works for at most 300 s (a new one each call) to the same CSV the stream returns, byte for byte; the file is deleted an hour after it is built. An export of another organisation, or of another event, is 404; the same event already waiting returns the same export; a third waiting export of one organiser, or a fourth of one organisation, is 429; over 200,000 scans 413; storage not configured 503. Additive: the stream route is unchanged.
  Review fixes: only an organiser (`ticketing.events.manage`) may set `allow_typed_numbers`
  (a gate lead gets 403 with `PrintixTypedNumbersNotAllowed`); an event holds at most 20 active
  gate codes (a 409 when full; a revoked or expired code frees its place); a pairing create
  answers `Cache-Control: no-store`. An organiser-made event is dated at most a year ahead and
  closes at most seven days after its event date (422). A ticket or pairing of another
  organisation and a missing one answer the same 404. The read bucket is 120 a minute and the
  write bucket 30 a minute per user; if the limiter's backend is down the request is allowed
  (logged). The import report's weak-barcode counts are event-wide: tickets already on the event
  plus this file's valid rows.
  `GET /admin/events` (superuser, every event) and `POST /admin/events/{id}/organisation`
  (set or clear `organisation_id`) are in the admin zone; `POST /admin/events` takes an
  optional `organisation_id`. Either call refuses an organisation that is suspended or not
  entitled to `printix` with 422 (`PrintixOrganisationIneligible`); an unknown event is 404
  before any organisation is checked. Owners and admins of an entitled organisation hold both
  organisation keys implicitly (ADR-0044), so with the `ticketing-member` role they can use these
  routes. Bundle grants need `ticketing.team.manage` (owners and admins hold it). The event's
  organisation foreign key has no `ON DELETE` rule: an organisation that owns events cannot be
  deleted until they are moved or cleared.
- **`me/*`** (a `printix` app session that passed the authenticator; no organisation header):
  `GET /me/organisations` lists the organisations where the person is an active member, the
  organisation is entitled to `printix`, and they hold `ticketing.events.manage` or
  `ticketing.gates.manage`. Each item has `id`, `name`, `can_manage_events` and `can_manage_gates`.
  An empty list for non-members. Another app's token is 401; an account session or a session
  without the authenticator step is 403.
- **`public/*`** (no account; `Authorization: Bearer <pairing secret>`, checked on every
  call): `POST /admissions` with `{value}` and `GET /summary`. An admission answers 200 with
  a stable `outcome`: `admitted`, `already_admitted` (with the first admission's time and
  gate), `void`, `unknown` (also used for a value on another event) or `event_closed`.
  A revoked pairing answers 403, an expired one 403, an unknown secret 401, and more than
  120 scans in a rolling minute 429 with `Retry-After`.
- **Offline scanning** (same pairing auth; ADR-0060 offline amendment):
  `GET /public/offline-tickets` returns the event and its tickets with `printed_number`,
  `state` (`valid`, `void`, `admitted` with time and gate) and `barcode_hash` (HMAC-SHA256
  of the barcode keyed with the list's `hash_key`, 32 hex characters); never a barcode;
  4 reads a minute per pairing. `POST /public/offline-admissions` takes 1 to 100
  `{client_ref, value, scanned_at}` and answers `results` (one per handled item, in order,
  each a scan result plus `client_ref`), `deferred` and `retry_after_seconds`. Barcode
  only; the first admission the server records wins; any outcome other than `admitted` is
  a conflict. A scan made before the event closed counts even if it syncs after; a scan at
  or after the close answers `event_closed`, and a sync more than 12 hours after the close
  is `event_closed` whatever the scan time. A repeated `client_ref` returns its first
  answer. Answers other than `admitted` share 60 a minute per pairing; past it the rest of
  the batch is `deferred`. `scanned_at` outside 2020-01-01 UTC to a day ahead is a 422. 12
  requests a minute per pairing. The summary's `offline_conflicts` counts offline
  admissions not recorded. Both routes answer 409 with `code: offline_not_available` when a
  barcode is its printed number or shorter than 12 characters (the list is then not sent);
  live scanning is unaffected.

Adding an outcome code or an optional field is additive; removing one is breaking.

## Airport tenancies (ADR-0067, issue #1898)

See the [tenancies reference](tenancies-reference.md) for `/api/v1/tenancies/org`,
explicit membership grants (given by an owner with a two-step session) and private `tenancy-document` uploads. Storage requires
`tenancies.documents.attach` to start and complete one and `tenancies.documents.read`
to fetch its link. Contacts have their own routes and keys, and a hand-over is confirmed by an account that did not record it last. `POST /leases/{tenancy_id}/end` always takes a JSON
body: `reason` is needed while items are out, otherwise send `{}`.
The unit and company lists accept an optional exact `unit_id` and `tenant_id`,
respectively, scoped to the header organisation.

## Barrels Parking

See the [Barrels Parking reference](carpark-reference.md) for `/api/v1/carpark`. The public
route answers `level: null` when no record is younger than two hours: show "not known",
never the last level.

## Airport passes (ADR-0067, issue #1888)

[Pass applications, security checks and visitors](passes-reference.md) use
`/api/v1/passes/org/`, an account session, the organisation header and the
`passes` entitlement. Owners and administrators can apply; the work of the desk and the
manager requires an explicit role grant.
`GET /visitors` lists every visitor pass that is out; `overdue=true` keeps those
past their time.
Application creation and visitor issue accept an optional `Idempotency-Key` header.
Corrections accept the optional application `version` that was shown.
When saving an [access level](passes-reference.md), omit `replaces` to save
without comparing the previous level. Send the level that was read, or null
if the code was unused, to reject a conflicting change with 409.

## Security shifts (ADR-0067)

[Posts, patrol rounds, handovers and security reports](guarding-reference.md) use
`/api/v1/guarding/org/`, an account session, the organisation header and the `guarding`
entitlement. Every key of the work needs an explicit role grant. An officer reads only
their own reports (404 for another person's). A shift shows the handover preview
while it runs and the saved summary afterwards. A new report link requires an open
incident the caller can read. Closing the incident preserves the link.

A role says what a person may do; the security manager sets at which airports, with
`PUT /setup/staff/{user_id}`. Records of another airport answer 404, and `GET /people` needs
`airport`. This product has not been released before, so no client breaks.

## Operations log (ADR-0067, issue #1874)

Organisation zone only, under `/api/v1/opslog/org/`, acting for `X-Barrels-Organisation`.
The organisation needs the `opslog` entitlement; each route names one organisation key
(`opslog.entries.read`, `opslog.entries.write`, `opslog.entries.edit`, `opslog.entries.private`,
`opslog.settings.manage`; bundles `opslog-writer` and `opslog-supervisor`; owners and
admins hold all). Another organisation's log, category or entry is 404, and so is a
private entry for a member without `opslog.entries.private`.

- Logs: `GET|POST /logs`, `PATCH /logs/{log_id}`. Edit rule `open` (the author edits,
  within `edit_window_minutes` when set), `append_only` (comments only) or `locked`.
  Archived logs refuse new entries, edits and comments with 409.
- Categories: `GET|POST /logs/{log_id}/categories`, `PATCH /categories/{category_id}`.
  At most three levels (422 deeper); names unique among siblings, ignoring case (409).
- Entries: `GET|POST /logs/{log_id}/entries` (keyset, newest `occurred_at` first,
  `next_cursor`; filters `occurred_from` inclusive, `occurred_to` exclusive,
  `category_id` with its subcategories, `author_id`, `source`, `q`),
  `GET|PATCH /entries/{entry_id}`. Automatic entries cannot be edited. Every change
  is audited with the earlier text under the organisation's history.
- Comments: `POST /entries/{entry_id}/comments`; never changed or removed.
- Automatic entries: other modules enqueue outbox topic `opslog.entry_post`
  (payload in `src/opslog/messages.py`). Without `log_id` the entry goes to the
  oldest active log with `automatic_entries`; with no such log, or no entitlement,
  the message is dropped. A bad payload or another organisation's `log_id` is
  dead-lettered.
- Airport: a log carries an optional `airport` (ICAO, four letters; `POST /logs`,
  `PATCH /logs/{log_id}`), and so does an incident. A log without one belongs to the
  report of "no airport named".

### Actions, daily report and projects (issue #1873)

Same organisation header and `opslog` entitlement; one key for each step. Bundle
`opslog-report-writer` holds them all with `opslog.entries.read`, and is given by hand;
`opslog-supervisor` holds none of them. `opslog-report-reader` holds
`opslog.entries.read` and `opslog.reports.read`.

- Actions are the log's open items with an owner and a last day, not a second list:
  `GET /actions` (`opslog.entries.read`; `show=unfinished|finished`, `mine`, `airport`,
  `skip`, `limit`; late ones first), `POST /logs/{log_id}/actions` and
  `PATCH /actions/{entry_id}` (`opslog.actions.assign`), `POST /actions/{entry_id}/start`
  (`opslog.entries.write`), `POST /actions/{entry_id}/drop` with a `reason`
  (`opslog.actions.drop`), `GET /people` (`opslog.people.read`; id and shown name of the
  active members who may read the log, `sees_private`, and `left_out` when the list is
  cut). A private action given to somebody who may not see private entries is 422. Done and open again stay
  `PUT /entries/{entry_id}/follow-up`. A closed action answers 409. `source` links the
  record it comes from by kind and id; one the writer may not read is 422.
  `PATCH`, `start`, `drop` and `PUT /entries/{entry_id}/follow-up` take an optional
  `expected_updated_at`: the `updated_at` you read. When the action was changed since
  they answer 409 with the current `updated_at`; a form always sends it. A repeated
  `start` of an action already started answers it unchanged.
- `GET /logs` answers `can_manage`: whether the reader holds `opslog.settings.manage`.
- `PATCH /logs/{log_id}`: a log without an `airport` can be given one. Once a daily
  report of its airport was sent for a day since the log's first entry, changing or
  clearing it is 409: archive the log and start a new one.
- A new action, project or project note takes an optional `Idempotency-Key` header
  (ADR-0026): a repeat by the same person within 24 hours makes nothing new and answers
  the record as it is now, with `Idempotency-Replayed: true`.
- Daily report: `GET|POST /daily-reports` (`opslog.reports.read`; `.write`, one for each
  airport and Grenada day, a repeated POST opens the same one),
  `GET /daily-reports/{report_id}` (as sent; `version` for an earlier one),
  `GET .../draft` (gathered live) and `PATCH` (`opslog.reports.write`; `revision` guards
  against overwriting, 409), `POST .../submit` (`opslog.reports.submit`; from the second
  time on a `reason` is required), `GET .../pdf`. Versions are never changed.
  Each part has a `state`: `reported`, `not_reported` with a `note`, or `hidden` when the
  reader lacks the module's own read key. Private entries are never in a report.
  Actions, incidents and warnings read as they stood at the end of that day (or now,
  while it is not over), also in a version sent later; only an action's owner, team and
  last day are today's. An automatic log entry keeps the read key and the airport of the
  record it is about. `gaps` says in words what a part leaves out. The draft's
  `cannot_send`, and a 403 on submit, name who can send when the sender may not read a
  part the last version holds. Days before 2000 are 422.
  `past_airports` of the list names those of archived logs and projects only: a POST for
  an earlier day takes them too.
  The draft's `seen_key` stands for the gathered parts; sent back on submit (optional, a
  form always sends it) it answers 409 when they changed since. A 409 also says when a
  log was set to another airport after the last version, which a new one would lose.
- Projects: `GET /projects` (`opslog.reports.read`), `POST /projects` and
  `PATCH /projects/{project_id}` (`opslog.projects.manage`),
  `POST /projects/{project_id}/notes` (`opslog.projects.write`; state, percent, next step,
  risk; the newest note of a week counts). A note takes an optional
  `expected_latest_id`: the `id` of the `latest` note you read, null for none; when there
  is a newer one it answers 409. A form always sends it.

## Incidents (ADR-0067, issue #1876)

Organisation zone only, under `/api/v1/incidents/org/`, acting for `X-Barrels-Organisation`.
The organisation needs the `incidents` entitlement; each route names one organisation key
(`incidents.incidents.read`, `.write`, `.private`, `.close`, `.reopen`, `incidents.settings.manage`; the old `.manage` key is no longer checked by any route but bundles still hold it;
bundles `incidents-responder` and `incidents-manager`; owners and admins hold all).
Another organisation's records are 404.

- Categories: `GET|POST /categories`, `PATCH /categories/{category_id}`; checklist
  templates `POST /categories/{category_id}/checklist-items`,
  `PATCH /checklist-items/{item_id}`. A category's manager must be an active member (422).
- Incidents: `GET|POST /incidents` (page and size; filters `status`, `category_id`,
  `exercise`, `q` on title and reference), `GET|PATCH /incidents/{incident_id}`.
  References are `INC-<year>-<nnnn>` per organisation. New incidents are drafts.
  The optional `airport_or_unspecified` filter matches a four-letter airport code
  or incidents with no airport recorded.
- Lifecycle: `POST /incidents/{incident_id}/open` (copies the category's checklist; the
  category is fixed afterwards), `/close` (`.manage`; 409 while a required check is not
  done; closing locks every write with 409), `/reopen` (`.manage`, body `reason`).
- Response: `POST /incidents/{incident_id}/timeline` (time-stamped actions, insert only),
  `/notes` (insert only; private needs `.private` to write and to see),
  `PATCH /incidents/{incident_id}/checks/{check_id}` (`done`, open incidents only).
- Report fields (#1878, all optional, set on create and change, locked on close):
  `kind` (`near_miss`, `incident`, `accident`), `severity` (`no_harm`, `minor`,
  `moderate`, `severe`, `fatal`), `immediate_causes` (up to 5,000 characters),
  `recurrence` (`unlikely`, `possible`, `likely`); the list filters by `kind` and
  `severity`. A person carries `treatment` (1,000) and `treated_by` (120): health data,
  returned only with `incidents.incidents.private` (null otherwise), never in the list.
- Two comments: `POST /incidents/{incident_id}/department/comments`
  (`incidents.department.comment`) and `POST /incidents/{incident_id}/safety/comments`
  (`incidents.safety.comment`). Notes with `kind` `department` or `safety`, insert only;
  the detail names the latest of each (`department_comment`, `safety_comment`) and all stay
  in `notes`. Bundles `incidents-department-commenter` and `incidents-safety-office`;
  closed incidents refuse (409).
- Due at the safety office within 48 hours of `occurred_at`, worked out and never stored:
  `report_due_at`, `report_overdue` (still a draft past it) and `reported_late` (opened
  after it); an exercise has none. The list takes `report_overdue`. A late entry is accepted.
- Opening, closing and reopening enqueue `opslog.entry_post` with record
  `incidents.incident`, so the operations log gets an automatic entry when the
  organisation has it.

## Work orders (ADR-0067, issue #1880)

[Work orders API](workorders-reference.md) covers the organisation routes under
`/api/v1/workorders/org`, maintenance roles, private photos, asset labels, preventive
schedules, the `workorders.open` outbox message and the `workorders.order_changed`
integration event.
Asset, template and schedule creation accept an optional `Idempotency-Key`.
Asset and schedule edits accept the last seen `version` and return 409 on a
mismatch. Read a single schedule at `GET /schedules/{schedule_id}` and PATCH
the same path to edit, pause or resume it with `workorders.schedules.update`.
Ending it permanently with `ended=true` requires `workorders.schedules.end`.

Every POST on an order needs an `Idempotency-Key`. Status moves also need the order
`version`; comments, lines, photos and ticks do not. The person who completed the work cannot
close it. Nothing of this product was released before these rules.

## Operations photos and record links (ADR-0067)

- Photos: upload with `POST /storage/uploads` (app `opslog`, purpose `opslog-photo`, or
  app `incidents`, purpose `incident-photo`; JPEG, PNG or WebP up to 10 MB; private;
  metadata stripped on completion; the organisation must hold the product), then attach
  the id with `POST /opslog/org/entries/{entry_id}/attachments` or
  `POST /incidents/org/incidents/{incident_id}/attachments` (`file_id`, optional
  `caption`). A pending upload, another organisation's file or another purpose is 422;
  a duplicate is 409. Entry and incident details list `attachments`; read each photo
  with `GET /storage/files/{file_id}`. Attachments are never changed or removed;
  locked or archived logs and closed incidents refuse them (409).
- Record links (`src/organisations/record_links.py`): a domain that owns a record kind registers a
  resolver; a domain that shows a `(kind, id)` reference asks for its title. Operations
  log entries return `record.title` and `record.available`; the title is filled only
  for a viewer who may see the record (for `incidents.incident`, a holder of
  `incidents.incidents.read`), otherwise `available` is false.

- Incidents slice 2 (#1876): `POST /incidents/org/incidents/{incident_id}/parties` and
  `PATCH .../parties/{party_id}` (persons involved and witnesses; `contact_phone`,
  `contact_email` and `injury_notes` are returned only with `incidents.incidents.private`
  and are sensitive in the audit), `POST .../damage` (optional cost in minor units,
  default XCD) and `POST .../resources` (optional start and end times). All refused on a
  closed incident (409). Opening and reopening an incident alert the category's manager
  (`incidents.opened`, urgent; `incidents.reopened`), unless they caused it.
- Incident weather (#1876): `PUT /incidents/org/incidents/{incident_id}/weather` with
  `station` (ICAO, four letters). Without `report` it stores the METAR or SPECI nearest
  the incident's time from Met Service observations (90 minutes before to 30 after; 404
  when none); with `report` it stores the typed text as `manual`. Incidents return
  `weather` (`station`, `observed_at`, `report`, `source`). Closed incidents refuse (409).
- Starting the first Operations log with `POST /opslog/org/logs` requires
  `opslog.settings.manage`. Optional `only_if_no_open_log: true` returns 409
  when an open log already exists in the organisation. All creates for that
  organisation share a transaction lock. Omit the field to allow additional
  logs. Archived logs still reserve their names.
- Operations log daily summary (#1875): `GET|PUT /opslog/org/logs/{log_id}/summary-subscription`
  (`subscribed`; needs `opslog.entries.read`). Once a day (10:05 UTC) each subscriber who
  is still an active member with the read key is told, by bell and email
  (`opslog.daily_summary`), how many entries were written in the last 24 hours, the
  busiest categories and the latest lines. Private entries are never included; a log
  with no new entries sends nothing.
- `GET|PUT /opslog/org/categories/{category_id}/follow` reads or sets your own
  choice (`{"following": true}` or `{"following": false}`). Both need
  `opslog.entries.read`. Missing categories and those in another organisation
  return 404. Repeating a choice changes nothing. Following a category covers
  its subcategories. After a new entry commits, `opslog.category_entry` checks
  the read key again and uses each follower's bell and email choices. Only
  followers are told, not the roles added in the notification settings. Repeats
  share one unread notification per person and entry category; with the bell
  off and mail on, a follower gets one mail for each entry. A follow stays when
  somebody leaves the organisation or loses the read key, and counts again when
  they return with the key; account deletion removes it. Private entries
  tell nobody. Authors get no notice of their own entries. Moving an entry or
  making a private entry visible sends nothing.
  `GET /opslog/org/logs/{log_id}/categories` also returns `following`: the ids of
  the listed categories that you follow directly.

## Case engine, safety programme (ADR-0069, issue #1877)

Organisation zone only, under `/api/v1/cases/org/{programme}/`, acting for
`X-Barrels-Organisation`. Only `safety` exists; other programme values are 404. The
organisation needs the `safety` entitlement and the caller a key: `safety.cases.read`,
`safety.cases.write`, `safety.risk.accept`, `safety.investigation.approve`,
`safety.cases.close`, `safety.actions.verify` or `safety.settings.manage` (bundles
`safety-officer` and `safety-manager`; owners and admins hold all; `safety.cases.approve`
is no longer checked by any route, bundles still hold it).

- `GET /me` needs `cases.read`. It returns `permission_keys`, the sorted keys
  declared by the case engine for this programme that the caller holds here.
- `GET /members` needs `cases.write`. Search active members of this organisation
  by display name with `q`. The response has `data`, `count`, `page` and `size`
  (100 by default, up to 1000). Each choice has `user_id`, nullable `name` (people
  without a name to show come last) and `can_open_issues`: whether that person may
  read this programme's cases, without naming a role or key. Use the id as
  `owner_user_id`; a person who cannot open cases can still own an action.
- `GET /work` needs `cases.read` and is one call for all open cases: `open_cases`,
  `late_actions`, `waiting` (the total for the caller) and `waiting_groups` (`kind`,
  the full `count`, and the first 20 `items` with `case_id`, `reference`, `title` and,
  for an action, `action_id`, `action_title`, `due_date`). Kinds: `own_action` (open
  and theirs), `returned` (their investigation sent back; needs `cases.write`),
  `approve` (`investigation.approve`), `accept` (`risk.accept`; only when that
  residual is the newest assessment and was made since the last reopening) and
  `verify` (`cases.write` and `actions.verify`). Never a decision on the caller's own
  work. A kind with nothing in it is left out.
- To guard an edit, send the row's exact `updated_at` as `expected_updated_at`
  in the JSON body. Keep all six fractional digits. This applies to PATCH,
  grid PUT, case and action status, risk acceptance and investigation decisions
  including submit. Submit and approve also accept an empty request as before.
  Omission skips the check. Explicit null expects no stored row, for the default
  grid or an unwritten investigation. A mismatch returns 409 with `detail` and
  the current `updated_at` (null if absent), without saving. The comparison and the
  write share one row lock, and every write moves `updated_at` on by at least a
  microsecond, so of two writers with one version exactly one passes.
  Acceptance uses the assessment's version, derived from creation then acceptance.
  A risk assessment, a risk acceptance, an action status and the investigation's submit,
  approve, return and waiver also take the case's own `updated_at` as
  `expected_case_updated_at`, so that a correction of the case stops a decision made on
  the old text. The 409 then carries the case's `updated_at`.
  Selected factors count as an investigation edit. A case version does not cover
  changes to its children. Stage changes still check the current records.
- Reporting a case, adding a corrective action and assessing a risk accept an
  `Idempotency-Key` (ADR-0026, 24 hours). A repeat by the same person with the same
  body answers with the record of the first request and `Idempotency-Replayed: true`;
  another body or person is 409. Only the record's id is kept with the key.
- The same display-name rules as for `reported_by_name` apply to
  `assessed_by_name`, `accepted_by_name`, `done_by_name`, `verified_by_name`, `submitted_by_name`,
  `returned_by_name` and `decided_by_name`. Missing or hidden names are null.
- Risk grid: `GET|PUT /risk-grid`. The default is the ICAO Doc 9859 example grid
  (`custom: false`). A custom grid has 2 to 7 levels each way and one band
  (`acceptable`, `tolerable`, `intolerable`) per cell.
- Cases: `GET|POST /cases`, `GET|PATCH /cases/{case_id}`. References are
  `SAF-<year>-<nnnn>`. `source` names the record a case came from; it must be visible to
  the reporter (422 otherwise) and is returned with `title` and `available`.
  Filter the list by `source_kind` and `source_id` together. List and detail
  include `investigation_status`, `overdue_actions` (open and due before today
  in Grenada), `next_due_date` (earliest open date, including overdue),
  `current_risk` (`band` and `index` of the newest assessment of either kind) and
  `reopened_at` (closing needs a residual assessment made since). Missing values are
  null and an empty count is zero. The list is newest first; `order=urgent` puts late
  actions first, then the highest risk now (not rated comes before acceptable), then
  the oldest, as one order over all pages. `open_only=true` leaves closed cases out and
  `risk` (`intolerable`, `tolerable`, `acceptable`, `none`) keeps one level.
- Stages: `POST /cases/{case_id}/status` (`status`, `no_risk`, `reason`, optional
  `expected_latest_id` as for a rating below): reported,
  assessing, investigating, actions, monitoring, closed. Closing and reopening need
  `safety.cases.close`. Closing is 409 unless every action is verified and the latest residual
  risk is acceptable, or tolerable and accepted, and no initial assessment above
  acceptable is newer than it; `no_risk` with a `reason` closes a
  report with no hazard. Closed cases refuse every write (409).
- Risk: `POST /cases/{case_id}/risk-assessments` (`kind` initial or residual,
  `likelihood`, `severity`, optional `expected_band`: 409 with `current_band` when
  the grid gives that square another band by now, optional `expected_grid_updated_at`:
  409 when the grid changed at all, null for the example grid, and optional
  `expected_latest_id`: 409 when another assessment of either kind is the newest by
  now, null for none); `POST .../risk-assessments/{assessment_id}/acceptance`
  (`safety.risk.accept`, `note`; only the latest residual, only `tolerable`).
- Corrective actions: `POST /cases/{case_id}/actions`, `PATCH .../actions/{action_id}`,
  `POST .../actions/{action_id}/status` (open, done, verified; verifying needs
  `safety.actions.verify` and someone who never owned the action or marked it done, also
  before it was handed on or opened again: 403). While an
  action is done or verified its title, description, owner and due date are fixed (409,
  open it again first). `done_by` says who marked it done and `can_verify` whether the
  caller may verify it. An action done before that was recorded has no `done_by` and is
  opened and marked done again before anybody verifies it (409). The owner is notified
  (`cases.action_assigned`). `POST .../actions/{action_id}/owner-corrections` (`user_id`,
  `reason`) records that an earlier owner had an open action by mistake, so that they may
  verify it. It needs `safety.cases.write` and is refused to whoever ever owned the action
  or marked it done (403; an organisation administrator without a part in it can always
  say it), and is never said of the present owner or of whoever marked it done or owned it
  when it was (409). The person counts as an earlier owner again once whoever said it owns
  the action or marks it done. `correctable_owners` lists whom the caller may name and
  `owner_corrections` what was said. `overdue` is true for an open action past its due
  date (the date in Grenada).
- Contributing factors: `GET|POST /contributing-factors`,
  `PATCH /contributing-factors/{factor_id}` (`category`, `name`, `is_active`). Reading
  never writes: until the organisation first writes a factor or an investigation, the
  list is the ICAO Doc 9859 starting suggestions (`is_default_suggestion` true, `id`
  null, not choosable). The first write stores the starting list, then applies the
  write. Names are unique per programme, ignoring case (409). Managing the list needs
  `settings.manage`; reading needs `cases.read`. `factor_id` is `cfa_` and 16 hex
  characters (422 otherwise). Retired factors (`is_active` false) cannot be newly
  chosen; a factor already chosen on an investigation stays valid.
- Investigation (one per case): `GET|PATCH /cases/{case_id}/investigation`. PATCH creates
  it on first use and needs the case in `investigating` and a draft. Fields:
  `what_happened`, `unsafe_acts`, `unsafe_conditions`, `root_cause`, `why_steps` (up
  to 5 `{question, answer}`, a blank question is 422, replaced whole) and
  `contributing_factor_ids` (at most 50, each `cfa_` and 16 hex characters, otherwise 422
  before any lookup; the field stays a plain list of strings in the schema; factors of this programme, replaced whole; a newly added one
  must be active, another organisation's or programme's factor is 422). The first write
  also seeds the starting factor list. Two first writes at the same moment seed it once:
  the one that loses the race backs out and carries on with its own write, it does not
  fail.
  `POST .../investigation/submit` (`cases.write`) needs what happened, a root cause and
  at least one why with every answer. `POST .../investigation/approve` and
  `.../return` (`reason`) need `investigation.approve`. Neither may be done by anyone who
  created, edited (at any point) or submitted the investigation (403); `can_decide`
  says whether the caller may do either now. `POST
  .../investigation/waiver` (`reason`, `investigation.approve`) records that no investigation is
  needed; it is 409 when the draft already has content, 403 for those parties, and it is
  allowed while the case is assessing or investigating. Approved and not-needed
  investigations are read-only (409). Their factor names and categories are as they were
  at approval. Reopening the case returns the investigation to a clean draft (decision,
  waiver reason, return and submission cleared; the audit history keeps them).
- Moving a case to `actions` needs an approved or not-needed investigation (409
  otherwise); other moves are unchanged. Case detail carries `investigation` (null until
  written).
- API keys: the `safety.read` and `safety.write` scopes exist, but the case routes take
  a signed-in session only, so a key is refused (401/403).

## Admin console reads (`/auth/admin`, ADR-0070, #2311)

- `POST /auth/admin/roles`, `PATCH`/`DELETE /auth/admin/roles/{role_id}`: need
  `auth.roles.create`, `.update`, `.delete` (elevated global keys; a superuser holds
  them, no default role does) and a fresh step-up; a non-superuser holder also needs an
  MFA session (#3424 B3). A non-superuser holder is also refused (403) creating,
  renaming to, renaming or deleting a role whose name a notification setting lists in
  `recipient_roles`, so a key holder cannot redirect or drop notifications. Everyone,
  superusers included, is refused (400) a role name the audit log uses as a label
  (`superuser`, `none`), alone or as one part of a comma-separated name, on these routes
  and on `/auth/roles`. A role that already has such a name keeps it until renamed.
- `GET /auth/admin/roles` and `/{role_id}` need `auth.role_definitions.read`,
  `GET /auth/admin/role-assignments` needs `auth.role_assignments.read` and
  `GET /auth/admin/organisations` needs `organisations.platform.read` (elevated global
  keys; a superuser holds them, the `auth.*` ones are in no default role; a
  non-superuser holder needs an MFA session, #3424 slice 3).
- `GET /auth/admin/roles/{role_id}/holders`: needs `auth.role_holders.read` (same
  rules). Plain links plus
  organisation assignments inside their effective window, in one SQL union with
  paging. A plain link has no recorded date, so `since` is null for it.
- `GET /auth/admin/people/{user_id}`: same admission as the people list
  (superuser while `admin-console-roles` is off, `user.read.all` while on). Adds
  `role_links` and live `assignments` to the list fields; unknown id is 404.
- `GET /auth/admin/organisations?search=`: `id` and `name` of
  organisations that have an HR employer row (the only ones an assignment can
  name), for the grant picker.
- The holder, role assignment and person reads, and `GET /auth/access-reviews`, write a
  `people_read` audit row (ids and counts, never search text). The organisation picker reads no personal data and is not
  audited.

## Passkeys (`/auth/passkeys`, ADR-0082, #3092)

Code: `apps/api/fastapi/src/auth/passkeys/` (model, service, router; library `webauthn` 3.x). Every route answers 404 while the `passkeys` flag is off (audience `everyone` restricted by `environments`; an environments-only audience evaluates false). The pilot flag `passkeys-pilot` is checked on the resolved user after the assertion verifies and on registration with the session user: privileged staff (`privileged_mfa.is_privileged`) plus the flag's `user_ids`, never organisation membership. Anyone outside gets the same generic 400 as a bad assertion.

- `POST /sign-in/options` and `POST /sign-in/verify` are public (the signed assertion is the proof). Options return `{options, ceremony_token, expires_in_seconds}`; the auth site keeps the token in a `__Host-` cookie (Secure, HttpOnly, SameSite=Lax) and sends it back. The challenge lives in `auth_challenge` (`passkey_reg` / `passkey_auth`, five minutes), is consumed once, and every failure (origin, RP ID, replay, expiry, another browser's token, missing user verification, cross-origin frame, unknown, disabled or non-pilot credential) is one 400. Verify opens the same account session as an emailed-code sign-in (`app_name="auth"`). Accounts with two-step on send `totp_code` unless they are privileged non-superusers (their passkey stands in; the session records `mfa_method="passkey"` and `mfa_credential_id`).
- `POST /register/options` and `/register/verify`, `DELETE /{id}` need a sign-in from the last 10 minutes (403 `recent_sign_in_required`). Where two-step is required and the account already has a second factor, the session must have passed it (403 `two_step_session_required`). The first passkey of a privileged account needs a session opened by an emailed code (403 `mailbox_proof_required`), ends other sessions, alerts the account's own address and, for non-superusers, returns eight recovery codes once.
- Sign count: when either count is above zero the new one must be higher, else the credential is disabled, its stamps cleared, an audit row (`passkey_clone`) written and a notice sent; one 30-second late-arrival exception (counted from `last_used_at`) per stored write refuses only that sign-in. A changed backup-eligible flag disables like a clone.
- Every session a passkey opens records it in `sign_in_credential_id`, written in the same transaction (credential row locked) as the new sign count. Removing or disabling a passkey ends those sessions and the ones its stamps name, and takes back `mfa_verified_at`, `mfa_method` and `step_up_verified_at` where `mfa_credential_id` or `step_up_credential_id` names it. `require_mfa_session` refuses `mfa_method="passkey"` for a superuser (decision 6). `revoke_access_material` (account deletion, squatter cleanup) deletes passkeys; an email change leaves them. A privileged account cannot remove its last second factor (409).
- Limits: options and verify 30 a minute per address (route limit); failed verifications 10 an hour per account, counted only after a valid challenge and credential were found, and a locked account answers with the same 400; makes 10 an hour per account (429). Removal locks the credential row, then the account row, before counting the remaining passkeys, so two removals cannot take a privileged account's last two. Audit rows carry the credential row id only; no credential data reaches logs or Sentry.
- Staff two-step (#3095): `POST /second-step/{options,verify,recovery}` stamp an account session; `POST /step-up/requests` takes a required `action` key (`change_access`, `change_users`, `change_secrets`, `move_money`, `other_admin`; anything else is 422, and the approval page shows fixed wording, never caller text), then `/step-up/{describe,options,verify,redeem}`. The routes are new in this PR, so the required `action` is not a break against `dev`. A mailbox-only session never adds a passkey or an authenticator app beside an existing second factor (403 `two_step_session_required`), in every `AUTH_PRIVILEGED_MFA_MODE`.

## Joining a self-service app (#3081)

`POST /auth/apps/{app}/handoff` never answers 409 "Join" for a self-service app: it issues the code and marks it. `handoff_redeem`, after the app proves the `state`, grants the default role (audited `role_auto_grant`); the one exception is `account`, whose role is granted at handoff start. A `/continue` link someone else wrote joins nobody. Opening any self-service app's own sign-in link (for example `/auth/start`) while signed in does join you, with that app's default role only, never more, audited as `role_auto_grant`. Leaving a self-service app lasts only until the next sign-in to it. Explicit `join=true` still grants at once; staff apps still answer 409 "Request access".

## Met Office handover corrections

`POST /api/v1/aviationmet/org/handovers/{handover_id}/corrections` returns the updated
`HandoverPublic` (201). Send `text` and the lengths of the displayed `corrections`
and `removals` arrays as `seen_corrections` and `seen_removals`. On 409, read the
handover again before retrying. The server supplies the author and time.
`aviationmet.handovers.write` must come from a role grant. A handover with additions
cannot be replaced by a new version. See [Met Office shift](aviationmet-reference.md#met-office-shift).

## Aviation met warnings (`/aviationmet/org/warnings`, ADR-0079, #2884)

New in this branch, not yet on dev, so no client depends on it. The cancel route's body is a named `WarningCancel` object with an optional `reason` (an empty object cancels with no reason); it was briefly typed as nullable while the first slice was in review. A check posts `{"revision": n}` (the revision it read); an edit since answers 409. Free text (`remarks`, `runway`) is limited to the AFTN character set and answers 422 otherwise.

`GET`/`PUT /api/v1/auth/admin/people/{user_id}/date-of-birth` (#3425): staff view (`user.date_of_birth.read`, privileged: step-up, audited, no date in the audit row) and staff set of an earlier date or re-add (`user.date_of_birth.override`, privileged: step-up, reason 3 to 500 characters; a first add audits as `staff_added`). Both are limited to 20 a minute (429) and refuse the caller's own account, an erased account (404) and a superuser unless the caller is one (403).

## Organisation analytics (#3997, ADR-0075)

`GET /api/v1/analytics/org/dashboard` and `/org/export` take required `start` and `end` (at most 366 days) for the organisation in `X-Barrels-Organisation`; they need the `analytics` entitlement and the `analytics.dashboard.view` key (owners and admins). A day whose count is under 5 is withheld: `days[].count` is `null` in the dashboard and `fewer than 5` in the CSV. It is never merged into another figure (there is no `other`), so overlapping ranges cannot recover it; `total` sums the days shown. `PUT /api/v1/analytics/org/dashboard-switch` (owner only) switches the entitlement on or off and is audited under `organisation_app`. The routes were added in the same release, so no client sees the earlier `other` field.

## eRegister WMO delivery figures (#1311)

`GET /api/v1/eregister/wmo-deliveries[?station_id=78958&days=30]` is new in this branch, so no client depends on it. It takes an account session (`BrowserUser`, like the other eRegister routes; an app-scoped token is refused) holding `eregister.observe`, `eregister.qc` or `eregister.send`, and is `no-store`. Per UTC day it returns `expected` (every hour already due, 24 for 78958), `on_time` (sent within `on_time_minutes` of the observation hour), `late` and `missing`, plus `sending_off` (#4288): unsent hours inside a period when the station's sending switch was off (read from the `sends_enabled` audit entries), which are record only by design and so are neither `missing` nor in `expected`. The field is additive with default 0. A send counts for the observation hour of the report, whenever it left; the figures come from the eRegister send log, not from WMO. The gaa-admin page `/wxproducts/hourly/deliveries` reads it with the session cookie.

## eRegister publish age window (#4285)

`POST /api/v1/eregister/observations/{observation_id}/publish` now answers 422 for an observation older than 31 days (the missing-hours window). Newer observations behave as before; the request and response shapes are unchanged, only the 422 description is added.

`POST /api/v1/eregister/org/missing-hours/recover` also answers outcome `too_old` (hour over 7 days back, from #4281), a new enum value.
