# janitorial domain — agent context

**Owner:** GAA Janitorial department module.

This file holds the rules in short form. How each part works (layout, cleaner routes, clock-in, problems and photos, photo sweep, sites and clients) is in
[`docs/api/janitorial-reference.md`](../../../../../docs/api/janitorial-reference.md): read the section for the
area you change before editing it, and update it in the same PR.

Backs the gaa-admin `/janitor` portal and the Janitor phone app (`apps/pwa/janitor`) via `/api/v1/janitorial/*`; contract table `docs/api/contracts.md` → Janitorial portal. Related: ADR-0003.

## Invariants

- **Separate database:** self-contained, with its own Alembic history (`alembic.ini`, `migrations/`) and no references to HR/CAP/weather tables. Migrations are hand-written SQL (`janitorial_NNNN`); `downgrade()` deliberately raises because the catalogue is retained data. No hard deletes: deactivate.
- **Scope:** building grants limit where anyone except superusers and `janitorial.scope.manage` holders may act; a permission without a grant gives no management access. Shift times and empty zones follow the site (`access.require_site`), the staff list and rostering follow `staff_scope.py`. Staff and grant holders are Barrels Login user ids resolved through `src/auth/service.py`, never auth tables. The `app.janitor.access` key grants sign-in only.
- **Area codes** (`GND-A0010`) are printed on QR labels: never change or reuse them. Label tokens are `v1.<code>.<HMAC>` (HKDF-derived key off `SECRET_KEY`); rotating `SECRET_KEY` invalidates every printed label, so reprint them in the same change.
- **Cleaner routes:** `/janitorial/me/*` need `janitorial.work` and the caller's own active `staff` row (user id from the session, never path or body). A visit starts only from a signed QR token for an area on the caller's scheduled shift window; times are database time. Visits and clock-in are claims, not evidence for pay or service levels. Request ids use `ids.RowId` (oversized is 422, not 500).
- **Clock-in:** only the caller's own assignment (another's or unknown is 404), inside the window (else 403); idempotent per assignment and per `idempotencyKey` (reuse for another shift is 409); phone `deviceTime` is evidence only.
- **Public problem reports** (`POST /janitorial/public/problems`): signed label token, Turnstile, per-address and per-area rate limits (429, under an advisory lock), one 422 for every unusable label. A report stores no name or contact; `reporter_key` is a keyed hash, never the address, and is nulled after an hour.
- **Photos:** private `janitorial-photo` uploads owned by the contractor's organisation (from `contractors.organisation_id`, never the client); no organisation means 409 `PHOTO_PROOF_UNAVAILABLE` (fail closed). At most 5 per visit or problem (the parent row is locked before counting). Problem photos are read with `janitorial.shifts.manage` and building scope (else 404), visit photos need the separate global key `janitorial.visit_photos.open` (no role holds it by default) and the area's building in scope (`janitorial.shifts.manage` alone is 403); never call `uploads.authorised_private_link` with a client file id.
- **Shift overview and late scans:** the roster is the plan (nobody rostered is never "missed", and with no clock-in, scan or report it is "unknown", not late or missed); building scope as for problems (404). `scannedAt` only chooses the shift of a late send (at most 12 h old); visit times stay the server's.
- **Events and notices:** `janitorial.visit_recorded` and `janitorial.problem_reported` carry ids and labels only (no description, staff or reporter) and never fail the request. Notices go to current `janitorial.shifts.manage` holders, once per report.
- **Photo sweep:** deletes only unattached `janitorial-photo` uploads older than 24 h (row before object, counts only in logs); keep the age at least twice the Janitor outbox give-up time (12 h). The empty-table and nothing-attached guards skip the run and raise so monitoring alerts.
- **Contractor organisation link:** set only by `POST /contractors` (optional `organisationSlug`) or `PUT /contractors/{id}/organisation`, limited to superusers and `janitorial.scope.manage`; active organisation, one contractor per organisation, frozen once the contractor has a photo.
- **Sites and clients:** `client_organisation_id` and `contractor_sites` are set only through `sites/` routes (superusers and `janitorial.scope.manage`), with `change_events` history; a client organisation must be active, a contractor link needs the Janitor app. Denied link calls are logged through `access.require_scope_admin_for`.
- **Direction:** next phases (visits, assignments, issues, supplies; inspections, SLA; feedback) each need approval; decisions in `docs/products/janitorial-and-transport-data-model.md`. Read it and the Clean conventions in `docs/products/gaa-clean-quality-cms-proposals.md` before extending this schema.

## Read before you change

| Area | Reference section |
| --- | --- |
| Layout, `models.py`, migrations, seeds | Portal, database and layout |
| `access.py`, `history.py`, QR labels, `/me/*` routes, clock-in | Invariants and cleaner routes |
| Problems, photos, events, notices | Problems, photos and events |
| `photo_sweep.py`, `jobs.py` | Photo sweep |
| `sites/`, client and contractor links | Sites and clients |
| New phases, data model | Direction and data model |

## Tests
`tests/janitorial/` (`test_shift_overview.py`, `test_router.py`, `test_migration_0002.py`, `test_portal_api.py`, `test_cleaner_api.py`, `test_problems_api.py`, `test_photo_sweep.py`, `test_site_clients.py`, `test_janitor_app_sign_in.py`).
