# Ticketing domain decisions and specifications

**Status:** Active reference  
**Owner:** Barrels product (Barrels Events Scanner)  
**Last updated:** 2026-12-09

> Moved from `apps/api/fastapi/src/ticketing/AGENTS.md` (#3145) to keep the Codex instruction budget free. Every
> rule below is still in force. The short invariants an agent needs before
> editing stay in that file; the detail and dated decisions live here.

**Owner:** Barrels Grenada, the Barrels Events Scanner (ADR-0076; the Printix brand was
retired 7 Dec 2026). Barrels Grenada builds and runs the software. Never add GAA or GMS to
anything a gate or promoter sees. Organiser access for scanner staff (org zone, two role bundles) is the
amendment of ADR-0060, built. Decision record: `docs/adr/0060-printix-ticket-registry-and-pairing-auth.md`.

- **Tables** live in the `printix` schema of the main database: `event`, `ticket`,
  `pairing`, `scan_log` (migration `2026-11-14_printix_registry.py`, revision
  `printixregistry20261114`). Models are `Printix*` classes in `models.py` because
  `Ticket` and `Event` already exist elsewhere on the shared declarative base.
- **No personal data.** A ticket is a printed number and a barcode value. `pairing`
  keeps only `sha256(secret)`; `created_by` is an auth user id with no foreign key.
- **Four route zones (ADR-0025), the first two here, `org` and `me` under "Organiser access":**
  - `/ticketing/admin/*` (zone `admin`): superuser with an enrolled authenticator and
    an MFA session (`PrintixAdmin` = `MfaAdminUser` + `ticketing.manage`).
  - `/ticketing/public/*` (zone `public`): no account. The pairing secret is sent as
    `Authorization: Bearer <secret>` (`PairingDep`, read in `dependencies.py`).
- **Pairing secret:** `secrets.token_urlsafe(32)`, shown once in the create response,
  never stored, never logged. Checked on every call: hash lookup, then
  `hmac.compare_digest`, then revocation, then expiry. Unknown and malformed secrets
  are 401 with no reason given.
- **Typed numbers are off by default.** `allow_typed_numbers` is set per pairing at
  creation (default false). Off: only an exact barcode match admits, and the
  printed-number lookup never runs. On: a short all-digit value that is not a barcode
  falls through to the printed-number lookup, and that fall-through is capped.

## Rate limits

Counted from `scan_log` over a rolling 60 seconds, under the pairing's transaction
advisory lock (`service._lock_pairing`), so two concurrent scans cannot both read a
count under the cap. Refused scans are not logged.

| Limit | Value | Past it |
| --- | --- | --- |
| Scans per pairing (`SCANS_PER_WINDOW`) | 120 a minute | 429, `Retry-After: 60` |
| `unknown` outcomes per pairing (`UNKNOWN_SCANS_PER_WINDOW`) | 20 a minute | 429 for the unknown scan; valid barcodes still admit |
| Typed printed-number lookups (`TYPED_NUMBER_SCANS_PER_WINDOW`, only when enabled) | 20 a minute | 429 for the fall-through |
| `GET /summary` per pairing (Redis limiter, keyed on a hash of the secret) | 30 a minute | 429 |
| `GET /offline-tickets` per pairing (Redis limiter) | 4 a minute | 429 |
| `POST /offline-admissions` per pairing (Redis limiter) | 12 a minute | 429 |
| Every scanner route per client address (Redis limiter, `visitor_address`) | 600 a minute | 429 |

The per-address cap runs after authentication, so a flood of bad secrets still costs
one indexed lookup each. The cap is a string slowapi reads at import, so a test
cannot lower it on the gate routes; `test_hardening.py` proves the mechanism on a
probe route and checks the route limits.

- **Admission is one conditional UPDATE** (`service._stamp_if_unadmitted`: `WHERE
  status = 'valid' AND admitted_at IS NULL RETURNING`). Exactly one of two concurrent
  scans wins; the loser reloads the stored first admission. Do not replace it with a
  read-then-write.
- **Lookup order:** exact `barcode_value` first. Only when that misses, and the
  pairing allows typed numbers, and the value is at most six digits, the printed-number
  lookup runs (scoped to the pairing's event). A valid barcode is never refused by the
  typed cap.
- **Outcomes are 200 with a stable `outcome` code**, not errors: `admitted`,
  `already_admitted`, `void`, `unknown`, `event_closed`. `unknown` covers a value on
  another event too, so a pairing cannot probe for other events' tickets.
- **Barcodes never leave the server** in an API response (the admin list omits them).

## Import

- **Dry run first.** `csv_import.py` parses and reports line-numbered problems
  without touching the database. `service.import_tickets` checks clashes with tickets
  already on the event (`= ANY(array)` lookups, so large files stay under the driver's
  bind limit), locks the event row on apply, and writes every row or none. Limits: 2 MB,
  20 000 rows, 100 reported problems.
- **Barcode defaults.** A row with no barcode (blank cell, or no barcode column) uses its
  three-digit printed number as its barcode. The dry run warns; a real import is refused
  unless `allow_number_as_barcode=true` is passed. A header error reports no
  missing-column warning.
- **Barcode/number collisions** are refused in both directions, within the file and
  against the event: a barcode may not equal another ticket's printed number.

## Void

An admitted ticket cannot be voided. Voiding and unvoiding are conditional updates, so
they cannot race an admission. Nothing changes once the event is closed (409).

## Status moves

`transitions.py` holds the moves: `move_event` (open to closed, one way) and
`check_ticket_move` (valid to void and back; admitted cannot be voided). Inserts and the
void and admission UPDATE statements write status themselves; their `WHERE` clauses
settle races. The inventory test (`tests/test_state_machine_inventory.py`) lists both
columns.

## Audit, retention and the purge job

- **Audit.** `audit.py` tracks events, pairings and tickets; the acting administrator is
  set in each admin write (`audit.service.set_actor`), and the bulk writes (void, unvoid,
  import) are recorded with `record_change`. History never holds a token hash or a barcode
  value. Printix history is readable through the audit history API by superusers only
  (`registry.register_entity("printix_event", ...)`).
- **Retention.** `scan_log` keeps up to 128 characters of each scanned value. The worker
  job `purge_scan_log` (`jobs.py`, nightly at 03:40, registered in `register.py` and in
  `operational_metrics.JOBS`) deletes rows of events whose `closes_at` is more than 90
  days past.

- **Errors** are typed `AppException` subclasses in `exceptions.py`.
- **Logs:** pass values as `%s` arguments and use `extra={"subject_id": ...}`.
  Never log a secret, a barcode or a scanned value.

## Tests

`tests/ticketing/` on the main test database:

- `test_csv_import.py`: the parser alone (no database), including control characters,
  barcode/number collisions and defaulted barcodes.
- `test_import.py`: dry run, apply, clashes, barcode defaults and the flag, warnings,
  closed event, size and error caps, a 9,000-row file.
- `test_admin_routes.py`: superuser and MFA gate, event lifecycle, ticket list and
  void rules, pairing creation, expiry bounds, revocation, summary.
- `test_admission.py`: outcomes, barcode-over-number precedence, cross-event
  isolation, the 128-character log, the scanner summary.
- `test_pairing_auth.py`: header and secret checks, expiry, revocation, hashing at
  rest, no secret in logs or rows, the per-pairing scan cap.
- `test_hardening.py`: control characters, typed numbers, the caps (including a
  concurrent cap test), the Redis limits, authentication classes, void after close,
  attribution in the audit log, summary scoping, ticket order, the typed cap against a
  valid barcode, history readability, the purge job.
- `test_races.py`: held-transaction races (admission against admission, void against
  admission, two concurrent imports).
- `test_retention.py`: the 90-day purge rule and the job's registration.

Run from `apps/api/fastapi`: `../../../scripts/agents/api-env.sh uv run --frozen --package fast-back pytest tests/ticketing`.

## Offline scanning (ADR-0060 amendment)

- `GET /ticketing/public/offline-tickets`: the event's tickets with `barcode_hash` =
  HMAC-SHA256(key = `offline_hash_key(pairing)`, the pairing id's hex; message = the
  barcode), hex, 32 characters. Never the barcode. 4 reads a minute per pairing.
- `POST /ticketing/public/offline-admissions`: up to 100 queued admissions (`client_ref`,
  raw `value`, `scanned_at`). Barcode only. One transaction under the pairing's lock.
  `scan_log.scanned_at` is server time (so caps stay honest); the phone's time, kept
  between pairing creation and now, goes to `offline_scanned_at` and the ticket's
  `admitted_at`. A known `client_ref` (unique per pairing) is answered from its row.
- Offline rows are excluded from the live scan cap; unknowns share the live unknown
  cap, and past it the rest of the batch is `deferred` (not logged). 12 syncs a minute.
- **Close time.** `move_event` records `event.closed_at`. An offline scan counts only if
  its time is before both `closes_at` and `closed_at` (`_offline_refused_as_closed`). A
  closed event with no `closed_at` refuses every offline scan. A future phone time is
  clamped to server time, so it cannot pass the close.
- **Weak barcodes.** If any ticket's `barcode_value` equals its `printed_number`, or is
  shorter than `OFFLINE_MIN_BARCODE_LENGTH` (12), the list and the sync answer 409 with
  `code: offline_not_available` (`PrintixOfflineUnavailable`). No flag is stored; the rows
  are the record. A sync stores nothing. Online scanning is unchanged. The hash key is on
  the phone, so it only stops cross-pairing correlation.
- **Non-admission cap.** `already_admitted`, `void`, `event_closed` and `unknown` offline
  rows share `OFFLINE_NON_ADMISSIONS_PER_WINDOW` (60) per 60 seconds per pairing. Past it,
  the rest of the batch is `deferred`. New admissions are never counted against it.
- **Grace.** A sync more than `OFFLINE_SYNC_GRACE_AFTER_CLOSE` (12 h) after the close
  instant (the earlier of `closes_at` and `closed_at`) is `event_closed`, whatever the scan
  time.
- **Scan time bounds.** `scanned_at` must be between 2020-01-01 UTC and a day ahead
  (schema validator, 422). Inside those bounds the clamp still applies.
- Summary: `duplicates_refused` is live only; `offline_conflicts` counts offline rows
  whose outcome is not `admitted`.
- Tests: `tests/ticketing/test_offline.py`.

## Organiser access (ADR-0060 organiser amendment)

- **Ownership:** `event.organisation_id` (nullable FK to `org.organisation.id`, migration
  `printixorganisation20261116`). Existing and admin-made events stay NULL and are
  invisible to organisers. An administrator sets it with `POST /admin/events` (optional
  `organisation_id`) or `POST /admin/events/{id}/organisation`.
- **App and keys:** the `ticketing` app is registered in `auth/apps.py` (browser-only, no
  client secret, `email_code` only, `self_signup=False`, default role `ticketing-member`
  granting `app.ticketing.access`). Access is by that role only: a Barrels admin grants it
  like the other staff-granted roles, and it is not derived from membership. Organisation
  keys `ticketing.events.manage` and `ticketing.gates.manage` are `binding="organisation"`
  product keys; `ticketing.manage` stays the global admin key and is not a product key.
  Bundles: `ticketing-organiser` (both), `ticketing-gate-lead` (gates only).
- **Routes:** `/ticketing/org/*` (`org_router.py`, zone `org`). `GET /events` and
  `GET /events/{id}/summary` accept either key, through
  `organisations.dependencies.require_org_any_permission` (one dependency, so membership,
  entitlement and the 404 or 403 rules run once), then
  `privileged_mfa.require_mfa_session(..., app_key="ticketing")` on every call
  (`ticketing/dependencies.py: require_ticketing_organiser`). MFA runs after membership, so a
  non-member with an authenticator gets the same 404 as any other. Since ADR-0061, a
  token whose person has no authenticator is refused by `user_for_app` first (403, body
  `code` `authenticator_required`), before membership, so that refusal depends only on the
  caller's own authenticator state.
- **Self route (zone `me`):** `GET /ticketing/me/organisations` (`me_router.py`) lists the
  organisations where the caller is an active member, the organisation is active and
  entitled to `ticketing`, and the effective keys (`grants.effective_keys`, the same helper the
  org routes use) include a Ticketing key. Each item carries `can_manage_events` and
  `can_manage_gates` so the screen can hide what the person cannot do. Needs a `ticketing`
  app session that passed the authenticator (`require_ticketing_app_user`). No organisation
  header; a non-member gets an empty list.
- **Shared service:** `service.list_events` and `service.event_summary` take
  `organisation_id`; `get_event` filters in SQL when it is given. The admin routes pass
  `None`, which means no filter, and their behaviour is unchanged.
- **Sign-in safeguards (ADR-0061): on.** The `ticketing` app is registered with
  `max_session_hours=12`, `require_authenticator=True` and `privileged_members=True`, so a
  Printix session lasts at most 12 hours from its original sign-in, a person without an
  authenticator cannot sign in (403, body `code` `authenticator_required`), and a
  `ticketing-member` holder follows the privileged enrolment rules (emailed code for the first
  authenticator; a new enrolment ends their other sessions). Tests:
  `tests/auth/test_app_session_safeguards.py`. Details: `docs/api/app-session-safeguards.md`.
- **Who can use the organiser routes (ADR-0044).** An organisation owner or admin holds every
  organisation key of every entitled product, so both Printix keys, implicitly. Anyone made
  owner or admin of an entitled organisation who also holds the `ticketing-member` app role can
  therefore use the organiser routes; the app role is still required.
- **Team key.** `ticketing.team.manage` is the Printix team-management key (organisation-bound,
  so `grants.product_keys` includes it, and `team.managed_products` and `_team_manage_keys` pick
  it up). Owners and admins hold it implicitly. A bundle grant needs it: `grants.required_keys`
  adds `ticketing.team.manage` to every Printix bundle. No staff bundle carries it; Barrels adds
  staff, not this key.
- **Ineligible target organisation.** Setting or creating an event's organisation needs an
  active organisation entitled to `ticketing`; otherwise `TicketingOrganisationIneligible` (422).
  An unknown id is 422 "Organisation not found". An unknown event is 404, checked first.
- **Deleting an organisation.** The event foreign key has no `ON DELETE` rule, so an
  organisation that owns events cannot be deleted until its events are moved or cleared
  (`POST /admin/events/{id}/organisation` with null).
- **Writes and gate QR codes (`org_router.py`).** Events: create, close,
  import, list tickets, void and restore need `ticketing.events.manage`. Gate QR codes (a
  pairing is the QR code; the secret is shown once) need `ticketing.gates.manage`, so a gate
  lead can make and cancel them but not write events. Every route goes through
  `require_ticketing_organiser`, which runs the authenticator step and then a per-user limit
  (`ORGANISER_READS_PER_MINUTE` 120, `ORGANISER_WRITES_PER_MINUTE` 30, a Redis bucket per
  user id; the limit is counted after the key and authenticator checks). The organisation
  is always the caller's; the service functions take `organisation_id` and filter in SQL
  (`get_event`, and the ticket and pairing lookups through their event). The admin routes
  pass `None` and are unchanged.
- **Import report.** `short_barcodes` counts rows whose barcode is under
  `OFFLINE_MIN_BARCODE_LENGTH` (12) characters, and `barcode_equals_number` counts rows whose
  barcode equals the printed number (defaulted barcodes included). Either above zero means
  offline scanning is off for the event (rule 7). Both fields are additive on the shared
  report, so the admin import response gains them too.
- **Review fixes (PR #1542).** Typed numbers need `ticketing.events.manage` (checked in the
  router with `organisations.grants.has_org_permission`, so a gate lead gets
  `PrintixTypedNumbersNotAllowed`, 403). `MAX_ACTIVE_PAIRINGS_PER_EVENT` (20) caps active
  pairings per event, counted in SQL under the event row lock in `create_pairing`; the admin
  create uses the same service function, so the admin route is capped too. Organiser-made
  events: `event_date` at most 365 days ahead, `closes_at` at most seven days after the event
  date (`PrintixOrgEventCreate`, dates compared as the admin schema compares them). A ticket
  or pairing is looked up with its event's organisation in one query (`_ticket_for`,
  `_pairing_for`), so a foreign and a missing id answer the same 404. Weak-barcode counts are
  event-wide (`_event_barcode_weakness`, taken before any write). `create_pairing` answers
  `Cache-Control: no-store`, on the organiser and admin routes. The organiser limiter fails
  open: if `limiter.limiter.hit` raises, the request is allowed and a warning is logged with no
  ids.
- **Pairing defaults (owner, 16 Nov 2026).** Expiry six hours after the event closes, at most a
  day after; typed printed numbers off unless the request sets `allow_typed_numbers`.
- **Migration debt:** the foreign key `event_organisation_id_fkey` was added `NOT VALID`
  (migration `printixorganisation20261116`). A later migration must run
  `ALTER TABLE printix.event VALIDATE CONSTRAINT event_organisation_id_fkey` once the existing
  rows are known to reference real organisations (all are NULL today).
- **Onboarding order (first version, owner decision: Barrels adds people):** an organiser
  gets access in this order, and each step is a separate action by a Barrels superuser or
  the organiser:
  1. create the Printix organisation (`org.organisation`, kind `client`);
  2. turn on its `ticketing` entitlement;
  3. invite the person with a role bundle (`ticketing-organiser` or `ticketing-gate-lead`);
  4. grant the `ticketing-member` role (`app.ticketing.access`) to the person's account. This
     is a separate step: the organisation invitation does not grant app access;
  5. the person adds an authenticator on auth.barrels.gd/security (the account app has no security page yet) (required for every organiser route);
  6. they sign in at scan.barrels.gd (the `ticketing` app, email code).
  Steps 3 and 4 are one action now (`onboarding.py`, #1554): `PUT
  /admin/organisations/{id}/members/{membership_id}/access` and `POST
  /admin/organisations/{id}/members` (admin zone, `PrintixAdmin`, reason, audited) set the
  bundle and give or remove `ticketing-member` in one transaction. The grant has `granted_by` NULL
  (a non-member superuser's grant would otherwise count as inactive, `grants._granter_is_active`);
  `ticketing-member` goes only when no other Printix access remains. An email with no account is
  404 (no new invitation flow). Screen: admin `organisations/[id]` "Printix access". Guide:
  `docs/operations/printix-onboarding.md`. Tests: `tests/ticketing/test_onboarding.py`.
  **Sign-in role release (#1564, `app_role.py`, `access_watch.py`):** organisations imports no
  Ticketing code (#2873); `access_watch.register()` (manifest `registrations`) installs the
  watcher through `organisations.product_hooks.watch_access`. When a change ended a
  person's last Printix access (owner/admin or live bundle in an entitled organisation), the
  role goes and their `ticketing` sessions end: `members.apply_removal` (also the Barrels admin
  removal), `members.apply_role_change` on demotion, `grants.revoke_grant_detailed` (org-zone
  revoke and its cascade) and `service.set_app_enabled(printix, off)`. Each calls
  `product_hooks.before_access_change` after the roster lock (the watcher reads `holders_of(org)`)
  and `after_access_change` at the end (the watcher calls `release_lost`). A role given by
  hand to someone who held no access is left alone. Account deletion does the same through
  this module's step `account_deletion.on_account_deleted` (manifest `account_deletion`, #2873). Lapsed (expired) bundles are not swept.
  The members list uses one batch sign-in check (`auth.eligibility.eligible_user_ids_for_app`).
  Tests: `tests/ticketing/test_app_role_release.py`.
- **Tests:** `tests/ticketing/test_org_routes.py`.

## Organiser dashboard (#1555, `analytics.py`)

- **Routes (zone `org`, either Printix key, the reader limit; `Cache-Control: no-store`):**
  `GET /org/events/{id}/analytics` (arrivals per five minutes, entry rate over ten minutes, busiest
  five and fifteen minutes, per gate and per phone, refusals by reason, offline, totals, no-show
  rate), `GET /org/events/{id}/scans` (newest first, `size` at most 100) and
  `GET /org/events/{id}/scans/export` (CSV stream, its own `exports` bucket of 6 a minute, 2 at once).
  Another organisation's event is 404 before any query runs.
  **Background export (#3061)** for events too large for one request (the edge cuts a response at 100 s
  of silence and 120 s in all): `POST /org/events/{id}/scans/exports` (202) queues a row in
  `printix.scan_export` (migration `scanexport20261209`, model `TicketingScanExport`, no scan data) and
  `GET /org/events/{id}/scans/exports/{export_id}` polls it. Same key and `exports` bucket as the stream.
  `scan_exports.py`: the worker job `build_scan_exports` (`jobs.py`, seconds 20 and 50, 900 s timeout, one
  export a run, and none while another build is running: an advisory lock covers the check and the claim) claims the oldest `queued` row (`FOR UPDATE SKIP LOCKED`), runs `stream_scans_csv`, and stores the
  file only when it ends with `# end,<rows> rows` (else `failed`/`incomplete`), without that end line (#3213), under
  `ticketing/scan-exports/<organisation id>/<export id>.csv`. Status `ready` returns a presigned link of at most
  300 s (`SCAN_EXPORT_LINK_SECONDS`), made fresh on every poll; the file lives `SCAN_EXPORT_FILE_TTL` (1 h), after
  which the poll says `expired` with no link even before the same job deletes the object. The job also fails
  builds stuck over 20 minutes (`interrupted`), deletes the file of a failed row (the key is written at the claim) and deletes rows a week after they finish. Every export is looked up
  by event and organisation in SQL (another organisation's is 404). Same event waiting: the same export; at most
  2 waiting per organiser and 3 per organisation (429); over 200,000 scans 413; storage not configured 503. Status moves only through
  `transitions.move_export`. Logs carry export ids and exception class names, never a message. Tests:
  `tests/ticketing/test_scan_exports.py`. The organiser screen builds lists for events of 5,000 tickets or more
  (and falls back when a download stalls) with this job (`apps/pwa/printix/src/organiser/scan-export.ts`, #3204).
  The export has a 60 s statement timeout, a 600 s cap, refuses over 200,000 scans (413), ends with
  `# end,<rows> rows`; the screen treats a file without it as cut short and saves it without that line (plain CSV). The scans page reads each
  gate phone's newest rows from `scan_log_pairing_id_happened_at_idx` (migration
  `printixscanlogorder20261118`) through a lateral subquery.
- **Rules:** aggregates are SQL (four queries for analytics, CSV in keyset batches).
  Buckets use `date_bin` on the Grenada clock; a gate phone's last scan is the phone's own time
  for an offline scan. Arrivals count `ticket.admitted_at` (the truth); gates and refusals count
  `scan_log`. The arrivals list is zero-filled and cut to the latest 288 periods. A scan shows
  its ticket's `printed_number`, never `scan_log.value`: do not add that column to any
  response or CSV. CSV cells starting (after any spaces) `=`, `+`, `-`, `@`, tab or return get a leading `'`.
  Typed-off scans are never logged, so they cannot be counted; "unknown" also covers another
  event's barcode. Tests: `tests/ticketing/test_org_analytics.py`.

## Not built here

Ticket types, re-entry and the Barrels Events connection. The CORS allow-list for the
scanner origin is set in the deployment environment, not in this domain.

## Rename and retired paths (issue #2851, slice 1)

- The module is `src/ticketing` (was `src/printix`). Routes live under `/ticketing/{admin,public,org,me}` with `ticketing-*` tags. Permission keys are `ticketing.manage`, `ticketing.events.manage`, `ticketing.gates.manage`, `ticketing.team.manage` and `app.ticketing.access`. Roles are `ticketing-member`, `ticketing-organiser` and `ticketing-gate-lead`. The sign-in app key is `ticketing`; `auth/apps.py` maps the old `printix` key on lookup (`RETIRED_APP_KEYS`).
- The database schema stays `printix` (tables move in slice 6). Audit labels `printix_*` are kept on writes; the audit registry reads both names.
- `legacy_routes.add_retired_aliases` adds hidden `/printix/*` copies of every route (`include_in_schema=False`, `Deprecation: true`, `Sunset`, `Link` to the successor). Same endpoints, dependencies and limits. Sunset rule: removed in slice 7 after two releases on the new schema and 14 days with no `/printix` traffic. Tests: `tests/ticketing/test_legacy_aliases.py`.
- Data migrations: `2026-12-06_ticketing_schema.py` (E1, additive) and `2026-12-06_ticketing_keys_data.py` (D1, reversible data change; revokes `printix` sessions once, which the downgrade does not undo). Tests: `tests/ticketing/test_ticketing_keys_migration.py`.
