# analytics domain: agent context

Platform module (ADR-0075, #3997). Counts only: no device id, user reference, account id, IP address or visitor hash anywhere in `analytics.daily_count`.

- `models.py`: `analytics.daily_count`, one row per day, app, event, dimension (name, value), organisation and source (`server`, `posthog`, `ingest`); upserted on that key, so a rerun is safe. Kept indefinitely.
- `sources.py`: registry of server count sources. Analytics imports no product: a product registers a source from its manifest `registrations` (Bookings: `src/bookings/analytics_source.py`, `booking_confirmed`). `jobs.rollup_daily_counts` (05:10 UTC) rolls up the last two finished days.
- `service.dashboard`: one organisation's counts; a day under 5 is merged into `other`, and `other` is withheld when it is under 5 too (ADR-0075 decision 3). Barrels' owner view of exact small counts and the staff routes are ADR-0075 slice 2 (not built).
- Routes (`router.py`, zone `org`, `analytics` entitlement + organisation key `analytics.dashboard.view`, no API keys): `GET /analytics/org/dashboard` and `/org/export` (CSV) with required `start`/`end` (at most 366 days; required parameters keep them out of the live contract sweep), `PUT /analytics/org/dashboard-switch` (owner only; flips the `analytics` entitlement). Barrels staff switch GAA on through the organisation's app access.
- Tests: `tests/analytics/`.
