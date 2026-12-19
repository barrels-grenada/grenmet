# billing domain — agent context

**Owner:** Barrels platform/product capability. Stripe groundwork is kept isolated until an approved product consumes it; invoicing (P1-P3) is live in the control plane.

This file holds the rules in short form. How each part works (invoicing, app subscriptions, webhook, checkout, portal, trials) is in
[`docs/api/billing-reference.md`](../../../../../docs/api/billing-reference.md): read the section for the
area you change before editing it, and update it in the same PR.

## Invariants

- **Providers:** services depend on the `StripeGateway` protocol (`gateway.py`), never the SDK directly. Webhooks verify Stripe signatures (`InvalidStripeWebhookError`). No card rail is wired for invoices; another payment provider is an Ask-First change and a portfolio decision.
- **Invoicing access:** `invoice_router.py` (`/api/v1/billing`) needs superuser or `billing.manage` (`BillingManager`). A customer is a platform organisation (unique `billing.customer.organisation_id`). Audit history (`audit.py`: `billing_invoice`, `billing_customer`) is readable with `billing.manage`.
- **Money:** integer minor units (XCD cents), `Decimal` in `calc.py`, rounded half-up per line (subtotal, then tax on it); invoice totals are sums of rounded lines. Never compute totals in the client.
- **Numbering:** `billing.invoice_counter` row per issue year, locked `FOR UPDATE` in the issuing transaction: numbers are gapless and unique, drafts have none. Never hold that lock through the PDF render or S3 (`invoices.issue` commits number and status first, #2842).
- **Status machine:** `draft -> issued -> partially_paid -> paid`; `issued -> void` only while unpaid (reason required, audited). Only drafts are editable or deletable. Payments lock the invoice row, reject amounts above the balance and future dates (422).
- **Payments are idempotent:** `POST /billing/invoices/{id}/payments` requires an `Idempotency-Key` (scope `billing.invoice-payment`); the admin console keeps the key in client action state, never in a URL, and keeps it after a failed or unknown-outcome submit.
- **Reminders:** the stage row is unique `(invoice_id, stage)`, inserted with the email in one transaction; never derive "already sent" from the mail row (erasure rewrites `outbound_email.dedupe_key`, so an erased address would be mailed again). A mail lost after commit is not re-queued.
- **Transactions:** invoicing service functions `flush`, routers commit; reminders commit themselves (the worker owns that transaction). No provider or S3 call while a transaction or row lock is open (`end_transaction`; `tests/billing/test_no_network_in_transaction.py`).
- **Live switch (ADR-0065):** `BILLING_STRIPE_LIVE_ENABLED` off accepts only `sk_test_` keys, on only `sk_live_`; anything else is 503 before any request (`_require_stripe_key`). `src/payments` stays test-mode only. The legacy `POST /billing/checkout-sessions` is test-only and answers 503 while the switch is on.
- **Webhook `POST /billing/webhooks/stripe`:** verified with billing's own `STRIPE_WEBHOOK_SECRET` (300 s tolerance); refuses an event whose mode does not match the switch (503, nothing written). The event id is recorded in a savepoint (replay is a no-op), events older than `last_event_at` are ignored, the transition table refuses backward moves, and a row not yet written returns 503 so Stripe retries. Rows are looked up `FOR UPDATE`. `checkout.session.completed` does not move `last_event_at`.
- **App-subscription routes (zone `org`):** gated by `OrgAdmin` alone via `BillingOrgAdmin` (account or bookings studio token only; 404 for an outsider's organisation, no superuser bypass). Never gate them on a global key again; `billing.subscriptions.manage` stays in `permissions.py` for owner review.
- **Checkout:** the return URLs come from the caller's organisation and the app's registered plan page, never the request. Commit the customer and release locks before the provider call; a per-subscription idempotency key; a session Stripe reports `complete` is refused (409).
- **Portal:** always pass an explicit `configuration` (cancel `at_period_end`, `proration_behavior=none`: owner policy, no refund); never the account default.
- **Prices:** Bookings amounts live only in `bookings_pricing.py` (change with ADR-0065 and `docs/operations/bookings-pricing-runbook.md`). Seat sync (`seat_sync.py`) writes billed quantities to Stripe: off unless `BILLING_SEAT_SYNC_ENABLED`; only subscriptions carrying the new base price id; refused as misconfigured when the extra-login price id equals another configured price id; it reads first, uses an idempotency key per subscription, from, to and 10-minute window, states `proration_behavior=create_prorations` on every write, logs ids only and raises so the next run retries. `bought_logins` records what was bought and never caps a paying business.
- **Premium** is read only from subscription items, never metadata; only `active` grants it. Nothing is gated on it yet.
- **Trials:** only a `billing.app_subscription_trial` row grants one, used once per org and plan. No global trial setting.
- **Settings:** `BILLING_INVOICE_*` (legal entity name, VAT 15%, prefix) are provisional until registration and tax advice are confirmed; XCD and net 30 are owner decisions.
- **Not built:** the entitlement link (an organisation's app access). Do not add it without the owner's go and a flag that is off by default.
- Billing imports no app: apps register `plan_page` and `on_status_change` through `app_hooks.py`; a hook failure never fails the webhook.

## Read before you change

| Area | Reference section |
| --- | --- |
| `gateway.py`, webhook signatures | Stripe groundwork (unchanged) |
| `invoice_router.py`, `invoices.py`, `calc.py` | Customers and routes; Money and numbering; Status machine and payments |
| Issue, PDF, `emails.py`, `email_cards.py` | Issue and PDF |
| Receivables, `reminders.py` | Receivables and reminders |
| `audit.py`, `BILLING_INVOICE_*`, commit rules | Audit, settings and transactions |
| Live switch, tables, `app_subscription_transitions.py` | Live switch and tables |
| `bookings_pricing.py`, `seat_sync.py`, Premium | Bookings pricing, seats and Premium |
| `router.py`, `apply_stripe_event` | Routes, access and webhook |
| Checkout, resume, `_trial_days` | Checkout; Trials and legacy |
| Portal, `app_hooks.py`, return URLs | Access, portal and hooks |

## Tests
`tests/billing/test_billing.py`, `test_invoicing.py`, `test_app_subscriptions.py`, `test_no_network_in_transaction.py`; scope in the reference.

## Related
`docs/operations/provider-integrations.md`, `docs/exec-plans/barrels-foundations-plan.md` (P1-P3), `src/notifications/AGENTS.md` (outbox), `src/worker/AGENTS.md`.
