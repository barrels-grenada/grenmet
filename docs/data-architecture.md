# Data Architecture

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-11

Barrels Grenada currently uses a modular-monolith data model: several applications share one deployed PostgreSQL server, but each domain owns its database or schema boundary.

## Database Ownership

| Database | Owner | Main code | Migration tool | Notes |
| --- | --- | --- | --- | --- |
| FastAPI DB: local `app`, staging `app_staging`, production `app_prod` | FastAPI | `apps/api/fastapi/src` | Alembic | Every main-database domain (auth, HR, CAP, bookings, billing, events and the rest) |
| `wxwatch` | FastAPI + Scrapy pipeline | `apps/api/fastapi/src/wxwatch/` | Alembic | Weather image archive metadata |
| `wxproducts` | FastAPI | `apps/api/fastapi/src/wxproducts/` | Dedicated Alembic configuration | Authored products, observations, revisions, and preserved legacy weather tables |
| `eregister` | FastAPI | `apps/api/fastapi/src/eregister/` | Dedicated Alembic configuration | Observation register, QC, TAC, BUFR/IWXXM and WIS2 provenance |
| `janitorial` | FastAPI | `apps/api/fastapi/src/janitorial/` | Dedicated Alembic configuration | Staff catalogue and task definitions |
| `transport` | FastAPI | `apps/api/fastapi/src/transport/` | Dedicated Alembic configuration | Staff timetable and route catalogue |
| `gms_cms` (when provisioned) | Payload CMS | `apps/web/cms` | Payload migrations (`apps/web/cms/src/migrations`) | Editorial content; the only TypeScript backend |

> FastAPI owns weather, eRegister, janitorial, and transport databases. GMS Admin consumes generated API contracts; it does not connect directly to those databases. The databases and their backups remain separate.

The databases are provisioned by `infra/postgres/init-databases.sh` on first PostgreSQL volume initialization.

## FastAPI Database

FastAPI uses SQLAlchemy 2.0 and async SQLAlchemy for request handling. `apps/api/fastapi/src/model_registry.py` lists every main-database model module (domains with an ADR-0031 manifest declare theirs in `src/domains.py`), so Alembic autogenerate and `tests/test_alembic_drift.py` see the same tables.

The main database holds every domain that is not listed separately above (auth, HR, CAP, bookings, billing, payments, events, organisations and the rest; the mounted list is `MOUNT_ORDER` in `src/domains.py`). WxWatch, WxProducts, eRegister, Janitorial, and Transport keep dedicated database boundaries and API contracts.

Rules:

- Use Alembic for schema changes.
- Run `docker compose exec api uv run --frozen --package fast-back alembic upgrade head` to apply migrations in the local API container (the production image has no `uv`; prestart runs `alembic` there).
- Run API tests after migration changes.
- Keep migration files committed with the model change.

## WxWatch Database

`wxwatch` owns the `weather_images` table through FastAPI Alembic with indexes for observation time, spider/fetch time, fetch time, and URL/checksum lookup.

Rules:

- Edit `apps/api/fastapi/src/wxwatch/` for schema and route changes.
- Run `alembic -c src/wxwatch/alembic.ini upgrade head` from `apps/api/fastapi`.
- Regenerate the API client after route or schema changes.

The Scrapy pipeline writes weather image metadata into this database. Do not couple `wxwatch` data directly to FastAPI tables.

## WxProducts Database

`wxproducts` owns the structured meteorological product model. FastAPI owns its database and Alembic migrations under `apps/api/fastapi/src/wxproducts/`. The former web schema barrel remains a transitional reference for legacy product types.

Current schema families include:

- Morning, midday, and evening forecasts.
- Marine products.
- METAR/SPECI, TAF, SYNOP, BUFR, IWXXM primitives, and hourly observations.
- CAP and impact-based forecasting schema foundations.
- Tropical outlooks.
- Product metadata and suite grouping.

Rules:

- Edit models and migrations under `apps/api/fastapi/src/wxproducts/`.
- From `apps/api/fastapi`, run `uv run --frozen --package fast-back alembic -c src/wxproducts/alembic.ini revision -m "description"` and implement the migration.
- Apply with `uv run --frozen --package fast-back alembic -c src/wxproducts/alembic.ini upgrade head`.
- Do not generate new Drizzle migrations for these domains.
- Keep fixed-output PDF requirements in the document lane; do not force those dimensions into generic UI tokens.

## Backups

Production backup automation covers the six core production databases, plus `gms_cms` when `CMS_BACKUP_ENABLED=true`:

- `app_prod`
- `wxwatch`
- `wxproducts`
- `eregister`
- `janitorial`
- `transport`

The workflow uses custom-format `pg_dump`, verifies each dump by restoring into a temporary database, uploads to DigitalOcean Spaces, and keeps local files for 30 days. See [infrastructure.md](infrastructure.md#backups-and-restore).

## Personal data inventory and vendors

First draft for #2355 (part of the #2341 security audit), derived from the models, the domain `AGENTS.md` files, [ADR-0058](adr/0058-shared-profile-fundamentals-and-loyalty.md) and [security.md](security.md) "Data retention". It names categories and vendors only, never people or account identifiers. This is the single list the public privacy policy is checked against (the comparison is in `docs/privacy-policy-gap.md` (added by #2354)). Anything not confirmed from the repository is marked **to confirm**. The per-product statements built from it are in [privacy/README.md](privacy/README.md).

### Where personal data lives

| Store | Personal data | Retention | On account deletion |
| --- | --- | --- | --- |
| `auth`: `user`, `user_role`, `user_role_assignment` | Name, email, contact phone (`contact_phone`, optional, not the sign-in number and never verified), own postal address in Grenada (`address_line_1`, `address_line_2`, `address_town`, `address_parish`; optional, #3427; the country is always Grenada and not stored), date of birth (`date_of_birth`, optional, shown only to the person and to staff with a specific permission; never audited with its value, #3425), password hash, authenticator secret and recovery codes (hashed or encrypted: to confirm per column), roles | While the account exists | The row is kept and anonymised (ADR-0058 section 7): personal fields replaced (the address columns set to null), deactivated, roles removed, an `account_deletion` audit row written; the contact phone and date of birth are cleared too (the date leaves a yes-or-no marker). Earlier values in the audit log are replaced with `[redacted]` in the deletion's transaction for what deletion clears: the account phone (`account_contact`, `redact_phone_audit`), the address and photo description in the activation, photo and organisation-invitation rows (`redact_address_audit`, `redact_invitation_audit`) and, in HR's deletion step, the profile phone, emergency contact, gender and nationality always, and the date of birth and address history when they are removed (a person with an employment record keeps them and their history; #3532). Accounts deleted before that keep earlier values until a one-off clean-up (not built). The preferred name (`preferred_name`, optional; only the person, and authorised Barrels staff in the account's change history (`audit.view_sensitive`), see it) and the onboarding-skipped time (`onboarding_skipped_at`, #3427, PR #3525, merged 11 December 2026) are cleared by the same anonymisation; the profile-completed event (#3796) carries only the account id |
| `auth`: `session` | Hashed session token, user agent (up to 500 characters), IP address, app name, sign-in times | Changing your own password revokes all other sessions. A password reset revokes all previous sessions. Expired and revoked rows retain the IP address and browser details because there is no clean-up job yet (#2354). An administrator's password or email edit, deactivation, sign-in setup and activation confirmation, the emailed verification link, invitation acceptance and the retiring of an unverified password delete all session rows. Changing your own email deletes all except the current session. A `cms_access` change deletes only CMS sessions. | Account erasure deletes all session rows, including IP addresses and browser details (`revoke_access_material`). |
| `auth`: `terms_acceptance` | Account id, the Terms and Privacy Notice versions agreed to, where it was agreed (`sign_up`, `sign_in`, `re_accept`) and the time; no name, email or other personal value (#3419) | Append-only; no automatic purge | Kept, linked only to the anonymised account id: it is the evidence that the person agreed to the Terms (Electronic Transactions Act) |
| `auth`: `user_image` and `user-images` objects | Profile photo (EXIF and GPS removed on upload) | While the account exists | Row and stored files deleted |
| `auth`: `auth_challenge` (emailed sign-in, sign-up and verification links and codes; hashed token, purpose, the address in `data`, expiry) | Link and code hashes, the address the link or code was sent to, attempt counts | Deleted by the daily purge 7 days after they ended, with or without an account (`src/worker/retention.py`) | Rows of the account, and rows that carry only its address (`user_id` empty), deleted |
| `auth`: `superuser_invitation` | Invited email address, reason | Ended invitations deleted after 90 days | Open invitations deleted; ended ones stay until then, and the reason stays in the audit trail |
| `hr.*` (profile, address, employment, leave, attendance, timesheets, payroll, documents, signatures, training) | Employment and pay data, home address, signed documents, clock punches | Per employment law; no automatic purge | Per-field rule in security.md "Account deletion (anonymisation)" |
| `bookings.*` (`customer`, `booking`, `customer_note_version`, `waitlist_entry`, gallery) | Customer name, email, phone, booking notes, staff notes that can hold health details | No automatic purge; the business decides. Booking manage tokens purged after 90 days | Business keeps its record unless it erases the contact; erasing deletes notes and every note version |
| `contacts.*` (`contact`, `contact_consent`) | Contact name, email, phone, consent | While the organisation serves the person | Account unlinked; erasure by the organisation blanks the fields and keeps a hash tombstone |
| `contact_message`, `contact_data_request` | Message text, sender name and email | 24 months, purged daily | Not linked to the account |
| `org.join_request` (a request to join an organisation) | Account id and the organisation name as typed | 90 days after the last change, purged daily | Deleted |
| `requests.*` (`request`, `request_event`, `found_item`) | Sender name, email, phone, typed answers (assistance: the kind of help, which can point to health), staff texts; what is written about a found item and who collected it | Removed a set number of days after closing (default 180, per organisation, never longer than the form showed) or after two untouched years; daily job | Requests from the account's verified address are cleared |
| `list_subscription` | Newsletter email address | Pending rows deleted 7 days after the last confirmation email (a re-sent link extends it); unsubscribed rows keep only a keyed hash | Pending deleted, confirmed rows lose the address and keep the hash |
| `page_feedback` | Free-text comment | Comment cleared after 24 months | Not linked to the account (to confirm) |
| `notifications.*` (`outbound_email`, `notification*`, `email_suppression`) | Recipient address, rendered message, delivery state; suppression keeps only a hash | Final email rows 90 days; unsent kept until sent; occurrence rows 30 days | Person's email rows anonymised at once; their own notices deleted, and other people's notices about their requests lose their words |
| `outbox` rows | Queued event payloads that can carry addresses | Done or dead rows deleted after 30 days; unfinished rows are not purged | Mail queued to the person loses its content and its key at once |
| `organisations.*` (`membership`, `invitation`, `api_key`) | Member links, invited addresses, hashed API keys | While the organisation exists | Memberships and open invitations removed; accepted and revoked invitations keep their row with the address replaced by the deletion's placeholder |
| `billing.*`, `payments.*` (`customer`, `invoice`, `payment`, `app_subscription`, `intent`, `attempt`, `ledger_entry`, `refund`) | Billing name and email, provider customer and payment ids, amounts and dates; never card numbers | Financial records: to confirm period with the lawyer review (#934) | Kept as financial records (to confirm) |
| `events.*` (`orders`, `tickets`, `rsvps`, `member_profiles`, `messages`, `follows`, `threads`) | Buyer and attendee names and emails, messages between members, saved listings | No automatic purge | Buyer link hidden on organiser reads after erasure (#2235) |
| `push.push_subscription` | Browser push endpoint plus its public key and auth secret; no account link | Until the browser unsubscribes, the push service answers 404 or 410, or 10 failures | Not linked to an account |
| `printix.*` (`pairing`, `scan_log`, `ticket`) | Ticket scan records, device pairing | To confirm | To confirm |
| `audit_entry` and domain audit tables (`cap.audit_event`, `approval_action_log`, `booking_event`) | Actor user id, field changes | 10 years minimum (documented, not encoded) | Kept; actor row anonymised. `audit_entry` and `baseline_audit` are append-only in the database (#2920): a trigger refuses DELETE and UPDATE, except that account deletion and the HR retention job replace values inside `changes` through `audit.service.redact_changes` |
| `storage.upload` and Spaces objects | Uploaded files (photos, attachments), owner and organisation ids | Unreferenced `booking-*` uploads swept within 25 hours; others while referenced | Profile photo deleted; other uploads stay with the organisation |
| `cases.public_report` (reports sent without sign-in), `cases.hazard_control` (`taken_by`) | A stranger's words, where and when; a name and contact only if the person gave them (never when they chose anonymous); an optional photo, re-encoded without place or camera data. No network address, no browser text, no account id. `taken_by` is the name of the person who took a control action, masked in the audit trail for readers without the sensitive-view permission | Decided for reports: name and contact go 1 to 60 months (12 unless the organisation sets it, never longer than the form said) after the report is sorted, or after it arrived while nobody has sorted it; the words, photo, place, time and state stay until staff remove them, and staff can remove the whole content at once ([security.md](security.md)). `taken_by` is kept with the control | Not linked to an account; nothing to erase by account |
| `tenancies.*` (`tenant`, `handover`, `issued_item`) | Contact names, roles, emails and phones of tenant companies; names recorded on handovers and issued items | No automatic purge; the organisation decides | Contact entries with the account's verified address removed; names on confirmed records kept |
| `staff_tickets.*` | Who reported, handled and wrote on a ticket, and free text that can name people | Deleted 730 days after the ticket closed (`remove_old_staff_tickets`); a ticket that is never closed is never deleted | Kept; actor anonymised via the user row |
| `guarding.*` (`duty`, `round`, `shift`, `report`, `report_note`, `workplace`) | Account ids of guards and supervisors, and at which airports they work; people described in the free text of confidential security reports, notes and handovers | No automatic purge. S.R.O. 9 of 2026, reg. 44, asks for at least 90 days; the organisation's security manager decides how long | The airports of the person are deleted, open duty and round end; the other ids stay and name nobody; free text kept as the organisation's record |
| `cases.*`, `incidents.*`, `opslog.*`, `stores.*`, `janitorial.*`, `transport.*` | Staff names or ids on operational records, incident parties (contact details, injury notes and the treatment given and by whom are health data: shown only with the private key; the history masks the notes and never holds the treatment) and photographs | Operational record: to confirm | Kept; actor anonymised via the user row |
| `aviationmet.shift_handover`, `aviationmet.shift_handover_acceptance`, `aviationmet.shift_handover_correction`, `aviationmet.shift_handover_removal` | Account id of who handed over, who took over, who added a correction and who removed words; free text that can name somebody (the page asks for roles, not names) | Who signed: 731 days, then emptied by a daily job. The text has no end date; an organisation admin can take words about a person out, on record | Kept; actor anonymised via the user row |
| `aviationmet.sent_report` | Account id of who recorded that a METAR, SPECI or TAF was sent | Who recorded it: 731 days, then emptied by a daily job. The entry has no end date | Kept; actor anonymised via the user row |
| `transport.check_ins`, `transport.run_steps`, `transport.runs.driver_user_id` | Which account boarded which bus run and stop; a driver's marks with the phone's time | The person: 90 days after the service date, also the run's driver (decided; the nightly job is switched off). The trip, `bus_label`, stop, times (also the phone's), number of check-ins and the marks' random `idempotency_key` stay. With other records, such as `transport.rider_stops`, they can still point to a person where few people use a stop or a bus. Also kept are the office's ids on a run (`assigned_by`, `cancelled_by`, `handled_by`) and the free text of a cancellation | Check-ins deleted by the worker after the account is deleted. Driver marks kept as account ids; anonymised via the user row |
| `transport.check_in_undos` | Which account took back a check-in, by the phone's time of the press | One day; removed every night, or at that rider's next undo | Deleted by the worker after the account is deleted |
| `transport.rider_stops` | A rider's saved stop and direction | Until the rider clears it | Deleted by the worker after the account is deleted |
| `gms_cms` database: `users` | Copy of the account of everybody who opened the CMS: account id, username, email | While the account exists | The CMS asks the API which accounts are deleted (`POST /auth/apps/cms/deleted-accounts/check`) when somebody opens it, at most every six hours, and replaces the username and email in its copy (`apps/web/cms/src/lib/deleted-accounts.ts`, #1986). What the person wrote stays, with the byline (first and last name) it was published under |
| Redis | Rate-limit counters keyed by client IP and account id, login lockouts, upload budgets, ARQ job payloads | Short time to live (minutes to a day) | Expires on its own |
| Backups | Every domain database, as full dumps | Daily dump on the production runner 30 days; dumps on DigitalOcean Spaces under `production/YYYY/MM/DD/` have no confirmed lifecycle rule (to confirm, see the backup issue) | Deleted data stays in a backup until the backup expires; there is no restore-then-redelete step (gap) |
| Container logs on each host | Request lines with client IP (Traefik access log), application logs without message text or addresses | Docker rotation, 3 x 10 MB per container | Not specific |

### Vendors that touch personal data

| Vendor | What it receives | Purpose | Retention and deletion |
| --- | --- | --- | --- |
| DigitalOcean (Droplets, Spaces) | Everything in the table above: databases, uploads, backups, logs | Hosting, object storage, backups | Spaces lifecycle: to confirm. Servers: our own rotation |
| Cloudflare (Pages, DNS and proxy, Turnstile, Access, Web Analytics) | Visitor IP and request metadata for every proxied request; Turnstile challenge data on forms; staff email codes for Access; cookieless page counts | Static hosting, DNS, spam checks, admin gate, visit counts | Cloudflare's own retention: to confirm |
| Resend | Recipient address, message content, delivery events (webhook back to us) | Transactional and newsletter email | Resend's retention: to confirm |
| Stripe | Billing name, email, card details entered on Stripe, payment history | Barrels subscriptions, Events card payments (test mode only for Events) | Per Stripe; we keep ids and amounts |
| WiPay | Cardholder data entered on WiPay, payment status | Card payments in Grenada for businesses that use it | Per WiPay; we keep ids and amounts |
| Sentry | Error events and scrubbed logs with internal user and organisation ids (ADR-0037); no names or email addresses (`send_default_pii` is off, the scrubber drops non-opaque ids); browser errors from the web apps | Error monitoring | Sentry project retention: to confirm |
| PostHog | Page events on public sites (no autocapture, no session recording, GeoIP off, no cookies): a cookieless count, and identified events under the consent rule of ADR-0075 (id in `localStorage`; on Events the internal account id, never one recorded as under 13); cookieless funnel events on bookings, events and similar apps (random per-load id, no person profile, GeoIP off); the auth app and `gaa-admin` also load the provider | Product analytics | PostHog project retention: to confirm; US or EU host chosen by setting |
| Google Analytics (GA4) | Page views from public sites only after consent | Site statistics (barrels.gd and GMS) | Google property retention: to confirm |
| Better Stack | Uptime probe results and heartbeats; no personal data sent by design | Monitoring and alerts | Not applicable |
| Web push services (FCM and other browser push services on the allowlist) | Push endpoint, encrypted alert payload | CAP alert delivery to subscribed browsers | Until unsubscribed or the endpoint answers 404 or 410 |
| Google (sign-in) | Google account identity during Sign in with Google | Optional sign-in | Identity row removed when access is revoked |
| GitHub (Actions, `production-backup` environment) | Backup credentials only; runs the backup job | CI and backups | Not applicable |
| Vercel | Nothing: `barrels.gd`, Elections and Babydoll were moved to Cloudflare Pages on 15 to 16 Nov 2026; the old projects are pending deletion (`operations/vercel-exit-plan.md`) | None now | To confirm the projects and their logs are deleted |

### Keeping this current

- A change that adds a vendor, a personal-data column, a store or a retention rule updates this section in the same pull request. Reviewers check the diff against the two tables.
- A personal column is also answered for "Download your data" (#2921): `tests/personal_data/export_map.py` lists it as exported (the domain's `personal_data.py` names the column and the case finds its mark in the file) or gives the reason it is not (employer's record, secret, another person's data, business's private notes). The guard `tests/auth/test_personal_export_map.py` fails for a column in neither list.
- Checklist for the author: (1) which table or vendor row changes, (2) retention and deletion on account deletion stated, (3) public policy checked against it (`docs/privacy-policy-gap.md` (added by #2354)), (4) `docs/security.md` "Data retention" updated when a purge is added.
- Proposed, not built: a guardrail test that fails when a new `*_API_KEY`, `*_DSN` or `*_SECRET` setting for an unlisted vendor appears in `docs/env.md`. Adding it touches `scripts/guardrails`, which is owner-merge.

## Data Governance Rules

- Do not share tables across domains. Use APIs, generated clients, or explicit import/export jobs.
- Do not let frontend code connect directly to FastAPI's database.
- Do not store raw session secrets. FastAPI stores hashed session tokens.
- Treat HR and identity data as sensitive.
- Treat CAP warning records, snapshots, and audit events as official operational records.
- Prefer append-only audit/history records for official products and warning lifecycle actions.
- Document retention and deletion behavior before implementing destructive cleanup.

## Current Gaps

- No repo-level ER diagram.
- No retention rule encoded for official records (the table below). A daily personal-data purge exists (`purge_expired_data`, `src/worker/retention.py`): contact, subscriptions, feedback comments, idempotency and outbox rows. Booking manage tokens are cleared by the daily Bookings job `clear_old_booking_manage_tokens` (`src/bookings/retention.py`).
- The restore drill workflow (`restore-drill.yml`, ADR-0021) runs twice a month (the 1st and the 15th, 05:30 UTC) and on demand; it has passed against the production backup.
- No cross-domain data lineage catalogue.
- Field-level audit (`audit_entry`, `src/audit`) covers only domains that opt in (HR, billing, organisations, contacts, rewards, stores and others); aviation, forecasts and system configuration are not registered.

These are governance and operations gaps, not hidden implementation details.

---

## Data Governance and Interoperability Strategy

This section defines how GMS manages data as an institutional asset and how it enables interoperability with regional and international partners.

### Data Ownership

| Data domain | Owner | Classification |
| --- | --- | --- |
| Observations (AWS, manual) | Observations Unit | Public (aggregated); Restricted (raw / unaggregated) |
| Forecasts and warnings | Forecasting Unit | Public |
| Aviation products (METAR, SPECI, TAF) | Aviation MET Unit | Public / AFTN |
| HR and identity | HR / Admin | Confidential |
| CAP alerts and audit events | Warning Lead / DTO | Public (published alerts); Internal (audit trail) |
| Archive | DTO | Public (products); Internal (audit) |
| System logs | DTO | Internal |

### Metadata Requirements

Every dataset and product must carry the following minimum metadata:

| Field | Requirement |
| --- | --- |
| `productCode` | Unique identifier from the product catalogue |
| `issuedAt` | UTC timestamp |
| `issuedBy` | Forecaster user ID |
| `approvedBy` | Reviewer user ID |
| `validFrom` / `validTo` | UTC timestamps |
| `disseminationChannels` | Which channels received the product |
| `archiveStatus` | Confirmed archive location |
| `dataSource` | Input datasets (observations, NWP, satellite) |

### Data Quality

| Scenario | Handling rule |
| --- | --- |
| Missing observation data | Display gap explicitly — never interpolate silently |
| Suspect / flagged observation | Flag visible in dashboard; exclude from automated products until reviewed |
| Late data arrival | Accept and store with original observation timestamp; flag latency |
| Corrected product | Correction linked to original; original not deleted; reason recorded |
| Duplicate record | Deduplicate on CAP `identifier` and product code + issue time |

### Data Access Tiers

| Tier | Description | Authentication |
| --- | --- | --- |
| Public | Published forecasts, warnings, CAP feed, observations summary | None |
| Partner | Detailed observation data, structured API, agency dashboard | API key (planned) |
| Internal | Forecaster workbench, approval workflow, HR, full archive | Staff account + MFA |
| Restricted | Raw logs, security audit trail, system config | DTO / ISDS only |

### Data Formats for Interoperability

| Format | Use case | Status |
| --- | --- | --- |
| JSON / REST | Public API and internal API | Active |
| CAP 1.2 (XML) | Warnings — multi-channel dissemination | Active |
| GeoJSON | Warning polygons; mapping | Active |
| RSS 2.0 | Alert syndication feed | Active |
| BUFR | Observation exchange (WMO standard) | Sandbox csv2bufr pipeline verified; production cutover pending |
| IWXXM | Aviation MET exchange (ICAO standard) | Schema foundations; encoding gap |
| WCMP2 metadata | WIS2 dataset discovery records | Sandbox dataset configured; validation and global discovery pending |
| GRIB / NetCDF | NWP model data | Planned for read-only WIS2Downloader subscriptions |

### Retention Policy

| Data type | Retention | Basis |
| --- | --- | --- |
| Aviation products (METAR, SPECI, TAF, warnings) | Permanent | ICAO Annex 3 QMS requirement |
| Public warnings and CAP snapshots | Permanent | Official record |
| Public forecasts and bulletins | 10 years minimum | Archive and verification |
| Observation data | 30 years minimum | Climate record |
| Audit events | 10 years minimum | Accountability |
| HR data | Per employment law | Legal requirement |
| System logs | 1 year | Operational need |

Only the personal-data purge above is encoded in a cleanup job; the retention periods in this table are not — this is a documented gap. No data within retention period should be deleted until formal retention policies are implemented and approved.

### WMO WIS 2.0 Readiness

WIS 2.0 is the WMO's next-generation information system for global meteorological data exchange. GMS's path toward WIS 2.0 compliance:

| Step | Status | Target |
| --- | --- | --- |
| CAP alerts available via public HTTPS endpoint | Implemented | — |
| WIGOS identifier coverage confirmed for international-exchange stations | Partial — MBIA pilot ID evidenced; remaining station audit and Carriacou status pending | Gates 1 and 4 |
| WCMP2 metadata validated for core datasets | Partial — sandbox synop dataset configured; global discovery unverified | Gates 1 and 2 |
| SURFACE → wis2box observation publisher | Verified on sandbox | Gate 2 production cutover |
| Core observation data published to Global Cache | Gap — requires production cutover and global verification | Gate 2 |
| WIS2Downloader operational feed | Confirmation required — no repository evidence | Gate 3 |
| CAP alerts published to WIS2 | Built, off by default — the WIS2 publish job is queued only when both CAP WIS2 settings are set; not switched on until the local wis2box is live (a gap in the order of hand-off must be closed first, ADR-0056) | Gate 4 |

Capability gates, ownership, evidence requirements, and the distinction between
observation and CAP publishing are maintained in the
[2026 WIS 2.0 Implementation Roadmap](./internal/wis2-implementation-roadmap-2026.md).

### Licensing

| Data type | Default licence | Notes |
| --- | --- | --- |
| Published forecasts and warnings | Open — attribution required | GMS as source must be cited |
| CAP alerts | Open — attribution required | Standard CAP terms |
| Observation data | Open — attribution required | Review with WMO data policy |
| Aviation products | Restricted to aviation use | ICAO-governed dissemination |
| Historical climate data | Open on request — review for commercial use | Pending formal policy |

A formal data licence and terms of use policy document has not yet been produced. This is required before the public API is officially launched.

### Auditability

The principle is: for any official product, GMS must be able to answer — who issued it, when, what did it say, who approved it, and how was it disseminated.

| Domain | Audit coverage | Gaps |
| --- | --- | --- |
| CAP warnings | Full — create, edit, submit, approve, publish, cancel, expire | None |
| Aviation products | Partial — schema records author; no full lifecycle audit yet | Full audit trail gap |
| Public forecasts | Partial — timestamp and author on product records | No formal approval audit |
| HR | Partial — workflow and timesheet records plus field-level history through `src/audit` | Coverage limited to registered models |
| System configuration | None | Gap — no config change log |

The CAP domain audit model should be extended to all official product domains as they are built out.

---

### Related Documents

| Document | Relationship |
| --- | --- |
| [Compliance Traceability Matrix](./internal/compliance-traceability.md) | WIS 2.0, WIGOS, BUFR, IWXXM obligations |
| [Aviation Compliance Plan](./operations/aviation-compliance-plan.md) | Aviation data requirements and retention |
| [Cybersecurity and Continuity Plan](./operations/cybersecurity-continuity.md) | Data access controls and backup |
| [Warning Operations](./internal/warning-operations.md) | CAP audit trail implementation |
| [Infrastructure](./infrastructure.md) | Backup commands and restore procedures |

## WxWatch FastAPI ownership

WxWatch retains its separate PostgreSQL database. FastAPI owns reads, ingestion and Alembic migrations (`src/wxwatch/alembic.ini`). The baseline adopts verified legacy history without dropping data. The follow-on migration adds collection leases, source-qualified product keys and timestamp provenance. Scrapy downloads original image bytes and submits metadata through authenticated HTTP. Gaa-admin is a presentation client. New immutable file keys include a content hash; existing files remain readable. Archive database backups must be paired with backups of the local image directory or object storage. NHC collection runs in `src/nhc` (its tables stay in this archive database) and the product/edition/asset catalogue is `src/wxwatch/catalogue.py`; forecast verification remains subsequent work.

### GMS-wide meteorological alignment requirement

All meteorological systems must be comparable by time, space and meteorological meaning: WxWatch, authored forecasts, CAP, SYNOP/METAR/SPECI/TAF, NHC guidance, SURFACE, WIS2box, GeoNetCast and research notebooks. BUFR/IWXXM are representations of records, not separate observation identities. Preserve originals and schema/decoder versions; link equivalent representations without silently merging reports.

The future comparison contract must distinguish observation/scan intervals, issue/run times, forecast validity, collection times and revisions; identify stations or geographic footprints with their coordinate systems; and preserve variables, units, vertical levels and quality/provenance. Unknown spatial or temporal precision stays unknown. Verification must choose a forecast issued before its evaluation cutoff and match the observation's spatial/temporal support. Separate domain databases and existing authoritative systems remain in place. Reuse `scripts/gms-ingest` for NHC collection and the accepted SURFACE-to-WIS2 publishing path (ADR-0010); do not introduce duplicate ingestion bridges. This requirement guides the WxWatch migration but does not claim those subsequent adapters are implemented.

Hybrid archive direction: model an asset independently of its physical replicas. A future local/cloud replica catalogue must record location, availability, checksum verification, replication attempts and last verified time. The current implementation chooses local or object storage; it does not yet provide replication, automatic failover or coordinated restore verification. Keep metadata/file backups paired and never treat synchronization as a backup.

### Observation compatibility API

FastAPI exposes `GET /api/v1/wxproducts/observations` as the time-aligned staff read contract for SYNOP, METAR and SPECI. The response keeps observation time, issue time, station identity, source payload and representation/publication provenance together. During migration it reads the legacy wxproducts observation tables; the adapter boundary is intentionally separate so its source can move to SURFACE without changing GAA or verification consumers. SURFACE remains authoritative for operational capture, QC and WIS2box publication.
