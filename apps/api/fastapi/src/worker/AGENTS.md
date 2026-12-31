# worker domain — agent context

**Owner:** Barrels platform runtime. ARQ worker on Redis.

This file holds the rules in short form. The job catalogue, schedules, the platform outbox and monitoring detail are in
[`docs/api/worker-reference.md`](../../../../../docs/api/worker-reference.md): read the section for the
area you change before editing it, and update it in the same PR.

## Invariants

- **Every job is idempotent, retry-safe, logged and monitored.** Persist job state in the database (like `CapJobEvent`), not Redis alone.
- **Health probes load only settings and Redis dependencies;** load task, database and image dependencies at startup or in the job. Keep a job module light (imports inside the function).
- **Manifests (ADR-0031):** a domain lists its jobs in `src/<domain>/register.py` (`WorkerJob`, `worker_modules`); `main.py` needs no edit. A job name used twice fails at load. A worker imports no product.
- **Platform outbox (PF2, ADR-0026):** `outbox.enqueue` inside the transaction that causes the effect (unique `(topic, dedupe_key)`, no commit); `drain_outbox` takes one row per transaction (`FOR UPDATE SKIP LOCKED`), backs off 60 s doubling to 1 h and dead-letters after 5 attempts. Mail has its own rule (`src/notifications/retry.py`): pauses that grow to 4 h (15 min for warnings and account mail) for about 12 h, ended sooner when the mail is no longer useful, and a run leaves the rest of the mail for the next one after three provider failures in a row. `last_error` holds only the exception type (never the payload's text), `done` rows have their payload cleared. Register handlers by importing their module through `worker_modules`. A payload can hold personal data (an `email.send` payload is the whole message): never log it, and an erased row's payload is emptied (`erase_payload`).
- **Dead letters** log `"Outbox message dead-lettered"` with `outbox`, `topic`, `outbox_id` and `attempts` only, never payload or `last_error`; `check_outbox_backlog` alerts above `OUTBOX_ALERT_THRESHOLD`.
- **Monitoring:** every ARQ cron job is wrapped by `@monitored` (Sentry Crons; `tests/worker/test_cron_monitor.py` fails otherwise). A failed run never refreshes the freshness time. Keep each freshness window at about twice the job's schedule and in step with it. Provider failures go through `src/provider_health.py`.
- **Retention (`purge_expired_data`, 03:30 UTC):** deletes contact messages and data requests 24 months after receipt, pending subscriptions after 30 days, page-feedback comments nulled after 24 months, idempotency keys after 24 h, `done`/`dead` outbox rows after 30 days, emailed sign-in links and codes (`auth_challenge`) 7 days after they ended. Batched, idempotent, logs counts only; policy table in `docs/security.md`. Booking manage links are cleared by Bookings, so this module imports no product. HR clears former staff personal details 6 years after employment ends (`src/hr/retention.py`).
- **Social posts:** the worker is the only container that receives the Meta token; live posting needs the `social-live-posting` flag and `META_*` settings, otherwise handlers record a dry run.
- **Newsletter:** `send_daily_newsletter` queues nothing until `NEWSLETTER_DIGEST_ENABLED` is true; deduped per (day, subscriber).
- **Sweeps** (`sweep_janitor_photos`, `sweep_booking_uploads`) delete the row before the object, log counts only, never keys or ids.
- **Legacy email drain** (`send_outbound_emails`) goes only once the query in the reference stays 0 after a deploy.
- **NHC:** the pull is operator-triggered on the `nhc-worker` queue, never a cron; its worker lives in `src/nhc/worker.py`.
- Existing loops (Events, notification deliveries, CAP, eRegister) are not moved onto the outbox.

## Read before you change

| Area | Reference section |
| --- | --- |
| A cron job's schedule or what it does | Jobs by domain; More jobs and sweeps |
| Dead letters, backlog alerts | Dead letters and outbox health |
| `register.py` manifests, Sentry Crons, freshness, test rules | Manifests, monitoring and rules |
| NHC worker, `purge_expired_data`, newsletter, `webhook.deliver`, social posts | NHC worker, retention and newsletter |
| `src/outbox.py`, email topics, reminders, order and booking expiry | Platform outbox and email |

## Tests
`tests/worker/` (`test_health_import.py`, `test_cron_monitor.py`, `test_platform_jobs.py`, `test_outbox_health.py`), `tests/test_outbox.py`, `tests/test_idempotency.py`; CAP publish tests in `tests/cap/`.

## Related
`src/cap/AGENTS.md`, `src/notifications/AGENTS.md`.
