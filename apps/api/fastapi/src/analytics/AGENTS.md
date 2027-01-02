# analytics domain: agent context

Platform module (ADR-0075, #3997). Counts only: no device id, user reference, account id, IP address or visitor hash anywhere in `analytics.daily_count`.

- `models.py`: `analytics.daily_count`, one row per day, app, event, dimension (name, value), organisation and source (`server`, `posthog`, `ingest`); upserted on that key, so a rerun is safe. Kept indefinitely.
- `sources.py`: registry of server count sources. Each source registers through its owning module's manifest `registrations`. Analytics imports no product. `jobs.rollup_daily_counts` (05:10 UTC) rolls up the last two finished UTC days.
  - Each source/day counts and upserts in one savepoint. An isolated failure rolls back that savepoint and logs an ERROR with the source, UTC day and traceback stripped of exception details. Cancellation and database disconnection abort the run.
  - The job commits successful counts before raising a summary for a failed cron check-in. The summary is excluded from Sentry error events because each source failure has already been reported. ARQ treats the summary as a terminal failure. The next run upserts the days still in its two-day window.
  - Bookings (`src/bookings/analytics_source.py`): booking business events from history.
  - Events (`src/events/analytics_source.py`): `order_completed` and `rsvp_created` for the organiser's organisation, or Barrels for an unlinked organiser. Cancelled RSVPs are deleted from the source table.
  - Auth (`src/auth/analytics_source.py`): `sign_up_completed` for Barrels, dated by account creation. Unfinished registrations and audited staff onboarding creations are excluded. Other admin, test and seed accounts lack a reliable origin marker and can count.
  - Events and Auth emit totals without dimensions and skip missing organisation rows.
- `service.dashboard`: one organisation's counts; a day under 5 is withheld (`count` null, CSV `fewer than 5`), never merged into another figure, so overlapping ranges cannot recover it; the total sums the days shown (ADR-0075 decision 3). CSV cells go through `src/utils/csv_cells.safe_cell`. Barrels' owner view of exact small counts and the staff routes are ADR-0075 slice 2 (not built).
- Routes (`router.py`, zone `org`, `analytics` entitlement + organisation key `analytics.dashboard.view`, no API keys): `GET /analytics/org/dashboard` and `/org/export` (CSV) with required `start`/`end` (at most 366 days; required parameters keep them out of the live contract sweep), `PUT /analytics/org/dashboard-switch` (owner only; flips the `analytics` entitlement). Barrels staff switch GAA on through the organisation's app access.
- `erasure.py`: account deletion queues the account id in `analytics.account_erasure` (the one table here that names a person, until sent); the hourly `jobs.erase_posthog_records` asks PostHog to delete that person and their events. Off until `POSTHOG_PERSONAL_API_KEY` (scope `person:write`) and `POSTHOG_PROJECT_ID` are set (`config.py`); requests wait meanwhile.
- Tests: `tests/analytics/`.
