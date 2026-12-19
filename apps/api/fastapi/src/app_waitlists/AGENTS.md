# app_waitlists module — agent context

**Owner:** Barrels platform. Product module (ADR-0077, `src/module_layers.py`): "Notify me when a coming-soon app opens" (#2475) and the "now open" mail (#2495). Split out of `subscriptions` in #2998; a pure move.

## What it owns
- Routes `POST /api/v1/subscriptions/public/apps/{app_id}/notify` (public, 10/min per IP, store Turnstile) and `POST /api/v1/subscriptions/admin/app-open/{app_id}` (needs global key `app_waitlists.app_open.send`, which superusers hold; every caller, superusers included, needs a fresh step-up, and a non-superuser holder also needs an MFA session and a fresh step-up, `require_global_permission_step_up`). URL prefix, OpenAPI tag `subscriptions` and operation ids are unchanged; mount `app_waitlists.app_waitlists`.
- Files: `app_waitlist.py` (coming-soon and launched app catalogue), `app_open.py` (the "now open" sender, outbox topic `subscriptions.app_open`, a worker module), `service.py` (sign-up and the per-address cap `APP_NOTICE_EMAIL_LIMIT`), `router.py`, `schemas.py`, `exceptions.py`, `hooks.py`.
- No tables. Rows are `app-open-<app id>` lists in `list_subscription`, which `subscriptions` owns. This module imports no model or table of `subscriptions` or `notifications`: reads, claims and markers go through `subscriptions.service` (`confirmed_rows`, `send_counts`, `claim_unsent`, `mark_notified`, `set_aside_row`, `get_confirmed_row`) and queued-mail cleanup through `notifications.dispatch.drop_unsent_by_key` (#3302). Pass the session; the caller keeps the transaction.

## Invariants
- Imports the kernel and platform modules (`subscriptions`, `notifications`, `organisations`, `audit`), never a product. `subscriptions` and `notifications` never import this module: `hooks.py` installs, from the manifest's `registrations`, what makes an `app-open-` list special through `src/subscriptions/list_hooks.py` (list names, the store site for links, the status page query, dropping a queued mail on unsubscribe, the send-time check).
- Everything else about these lists (sign-up, double opt-in, one-list unsubscribe, preferences, expiry purge) is the generic code in `src/subscriptions`. The settings `APP_OPEN_BATCH_SIZE` and `APP_OPEN_SEND_SPACING_SECONDS` stay in `subscriptions_settings`.
- `COMING_SOON_APP_NAMES` and `LAUNCHED_APPS` mirror the catalogue; `scripts/guardrails/app-waitlist-parity.test.mjs` fails on drift. Launch rules and the mail's behaviour: `docs/api/subscriptions-reference.md` (section "Notify me when a coming-soon app opens").

## Tests
`tests/app_waitlists/`: sign-up, cap and recipients (`test_app_waitlist.py`), the "now open" send, audit and unsubscribe release (`test_app_open.py`).
