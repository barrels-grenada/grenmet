# Notifications reference

**Status:** Active reference  
**Owner:** Barrels platform  
**Last updated:** 2027-01-02

How parts of `src/notifications` work. The rules a change must keep are in `apps/api/fastapi/src/notifications/AGENTS.md`.

## GMS time-based sweeps

The worker job `run_gms_notification_sweeps` runs every 5 minutes. Each sweep lives in the module that owns its data (`src/{cap,eregister,wxproducts,wxwatch}/gms_sweeps.py`) and is listed in that module's manifest as `notification_sweeps` (#2873). `src/notifications/gms_sweeps.py` holds the shared helpers and the runner (`run`, `run_steps`).

- **Failures:** a failing module or step is logged (`GMS notification sweep failed`, `extra.sweep`) and the next one still runs, so the job succeeds. A missing database is the exception: it fails the job after the other modules ran.
- **Order:** modules run in `DOMAINS` order, wxwatch last. eRegister runs `send_failed` (WIS2 and observation email alerts) before it opens its own database.
- **Failed warning deliveries** are CAP's `delivery_failed` (main database only, same `send_failed:cap_job:<id>` dedupe key).
- **Forecast overdue:** 15 minutes late, up to six hours. It reads `wxproducts.validation.DAILY_ISSUE_HOURS`: the three land forecasts plus the 05:00 Marine Forecast. The marine one is kept out of `ISSUE_HOURS`, which land-forecast selection, expiry and file names read.
- **Missing hourly observation:** from 15 minutes past, manual hours only, via the station schedule.
- **Others:** warning expiring, failed sends, queries and new NHC products.
- **Recipients** come from department-scoped role grants; `duty_forecasters` batches its permission lookups.

## Aerodrome warning notices

`aviationmet.warning_changed` goes to active members who hold a role chosen for it in Barrels HR (Setup, Notifications). Both channels are required for them, with the normal environment email rules, and the email carries no list-unsubscribe headers.

The worker checks the warning's state before it creates a notice, and the state and the recipient's eligibility again before the email. A five-minute delivery lease marks the email as being sent, so the database transaction is released while the email is rendered and sent.
