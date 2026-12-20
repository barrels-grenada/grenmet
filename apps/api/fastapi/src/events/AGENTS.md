# events domain — agent context

Tests live in `tests/events/` (and `tests/payments/`, `tests/worker/` for refunds and jobs), named after the module they cover.

**Owner:** Barrels product (Barrels Events, `apps/web/events`). Not a GAA/GMS module. Related: ADR-0003, ADR-0016, `docs/products/barrels-events-v1-definition.md`.

**Full specifications (organiser bridge and requests, outbox, activity log, orders and tickets, door admission, outlet cash, settlement, cancel/postpone/refund, paid tiers and payment reactions, org zone, verification moderation, images, profile edit, catalogue taxonomy, staff operations, refund terms and receipts, reminders): `docs/api/events-decisions.md`.** Read the matching section before changing that behaviour.

This file holds the rules in short form. How the scan jobs, invariants and tests work in full is in
[`docs/api/events-reference.md`](../../../../../docs/api/events-reference.md): read the section for the
area you change before editing it, and update it in the same PR.

## Invariants

- **Schema and sessions:** `events` schema of the main database (ADR-0003); people are auth `user_id` UUIDs, organisations and payment intents plain ids. Routes use the request's main session, so a ticket, its payment and its points save in one transaction.
- **Auth is app-scoped (ADR-0016):** members `EventsMember`, public reads `EventsViewer`; staff tokens are refused here and Events tokens on staff routes. `/events/manage/*` needs `events.organiser.manage` or an active admin/owner membership after the superuser-MFA check; moderation needs `events.moderate`; only verified organisers publish.
- **Org zone:** `/events/org/*` acts for `X-Barrels-Organisation` through `require_org_permission_or_staff`; another organisation's event or order is 404. Staff use `events.ops.*` keys, never superuser-implied (MFA for all but door), and get no path to `events.team.manage`. Order cancel (`events.orders.cancel`, staff `events.ops.cancel`) and event cancel (`events.listings.cancel`; with paid sales also `events.listings.cancel_refund`) are separate keys; a cancel that refunds money also needs the refund key, checked under the order lock.
- **Inventory:** sold never exceeds allocation. Lock order: listing, then order, then intent or tickets; tier rows `FOR UPDATE` in id order. Door admission is once per ticket (unique `admissions.ticket_id`). QR tokens (`BT1`, `BS1`) hold no personal data.
- **Money:** a paid order is created `pending_payment`, committed, then its intent (key `events.order:<order id>`). Handlers on `events.order_paid` / `events.order_refunded` are idempotent under the order row lock. A cancelled event refunds online orders in full with no fee; outlet cash is not refunded automatically. Settlement discrepancies are listed, never netted away.
- **History:** every organiser and moderation mutation writes exactly one `audit_entry` in the same transaction (no names, emails or free text; `audit.service.stage_entry`). Outbox payloads hold ids and public labels only. Sentry and logs hold no personal data; manual refund references never go to activity.
- **Lifecycles** only through `transitions.py` (`move_listing`, `move_order`, `move_ticket`, `move_connection`).
- **Layout:** `service/` imports point one way (`common` <- `people` <- `discover` <- `organiser_admin`, `messaging` <- `people`, `network` <- `discover`/`messaging`/`people`); do not close a cycle.
- **Safety rules** (`people.py`, `messaging.py`): DMs only between accepted connections or shared active group members (re-checked on send); blocks hide both people and drop connections; `connections` profiles expose only name and headline.
- **Listings:** only `published` + `public` appear in lists. Times are naive UTC; windows use Grenada days. Organisers cannot set booking mode `slots` or `external` (422). Tests never change the `events.categories` seed.
- **Scan jobs (ADR-0076):** grants are single-use, only `sha256` stored; device and volunteer keys are HKDF-derived, never `SECRET_KEY`; unset signing key is 503. Unknown, expired and ended grants share one 410. Scan routes require `require_mfa_session` for ticketing sessions. Admission is through the door ledger: a duplicate is reported with the first time, never silent. The ticket list carries no names and each download is audited (`scan_job.list_pulled`, ids and counts). Callers must still hold the door key; list and sync take door-key accounts only. Volunteer-invite keys are NOT accepted by the ticket list or scan sync yet (`scan_sync.py` derives only the job key): the #4004 requirement that the door ledger checks an invite is not revoked or ended before accepting a token under its key is not implemented, so implement it before accepting invite keys. Invite access ends at event end plus 2 h; every call re-reads the row so a revoke bites on the next sync.
- **Tests:** test organiser and moderator gates for real (`client_with_real_roles` plus `roles.user_with_role`); never override permission gates to test permissions.
- **Account deletion (#1318):** `account_deletion.on_account_deleted` is idempotent and runs in the deletion's transaction. A new table holding a person's data must be added to it.

## Read before you change

| Area | Reference section |
| --- | --- |
| Schema, auth, permission keys | Data, auth and permissions |
| Inventory locking, orders, refunds | Inventory and money |
| Audit rows, `transitions.py`, `service/` imports, safety rules | History, lifecycles and module layout |
| Listing visibility, times, catalogue | Listings, catalogue and direction |
| Scan jobs, ticket list, door ledger, volunteer invites, `scan_keys.py` | Scan jobs, ticket list and volunteer invites |
| `account_deletion.py` | Account deletion and logging |
| Test layout and fixtures | Tests |
