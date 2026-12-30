# forecast_verification AGENTS.md

Published forecasts scored against approved observations at MBIA (78958), issue
#4102. GMS owns the data (ADR-0033); Barrels processes it. Notes and limits:
`__init__.py`; definitions and what is not yet agreed:
`docs/operations/forecast-quality.md`.

## Owners and scope

- Product module, tier `high`, schema `forecast_verification` (main database, table `daily_score`), entitlement `gaa-admin`.
- Two read routes in the `org` zone, `GET /forecast-verification/org/mbia` and `GET /forecast-verification/org/tafs`, both behind `gaa-admin.forecast-verification.read` (declared in `register.py`). No superuser bypass, read only.
- Worker job `score_forecasts` (06:20 UTC = 02:20 Grenada, `jobs.py`) rescores the last 100 days with `service.score_recent`; upserts on `(station_id, day)`, so it is safe to rerun and a late approval fills in its day. Raise `scoring.METHOD` when what is compared changes: the next run then scores every older day again.
- Imports no other product (ADR-0077): wxproducts (`wxproducts/verification_source.py`) and eRegister (`eregister/verification_source.py`) register their sources with `src/verification_sources.py` from their manifests. For TAF verification so do aviationmet (issued TAFs) and aviation_reports (METAR, SPECI).

## Invariants

- The forecast matched is the evening outlook of the day before, newest revision saved before the day began (Grenada midnight), and for Tonight before 20:00; a late revision or a withdrawn product never counts.
- Approved (`accepted`) SYNOP readings only, the accepted one until its correction is accepted; recorded section 3 extremes only (an hourly air temperature never stands in for a missing one, but a lower one of the same hours counts for a minimum); the minimum of the 24 hours needs 18 hourly temperatures; a missing value is `null`, never zero and never a correct forecast.
- A forecast day runs from 07:00 to 07:00: `min_c` is compared with the lowest in those 24 hours (`day_min_c`), `tonight_min_c` with the lowest from 18:00 to 07:00 before it (GMS, 24 December 2026). The 24 hour rain of the 12 UTC report belongs to the day before the report.
- No result by forecaster, and no single day outside the staff route.
- The forecast is national, the observation one station: say so (`BASIS`), never present it as national accuracy.
- The MBIA report reads the score rows once for its waiting count, daily rows, headline and Measures. Temperature errors use the stored precision of one decimal place for both forecast and observation.
- Wind speed and direction need at least `scoring.WIND_HOURS_MIN` approved hours. The API returns that threshold as `wind.required_hours` alongside `wind.observed_hours` so the daily table can label partial readings. A mean direction also needs the hours that have one to carry at least half of the day's wind, counted by speed (`eregister/verification_source._direction`).
- Rain definitions are provisional until GMS approves them (`scoring.RAIN_DAY_MM`, `wxproducts/verification_source.RAIN_EXPECTED`); change them there only, with the doc.
- Reference forecast (#2426): Open-Meteo for the MBIA point (`open_meteo.py`, `ReferenceForecast`), worker job `fetch_reference_forecast` 22:00 UTC, off unless `OPEN_METEO_ENABLED` (free tier is non-commercial: licence or plan first). Rows are keyed by issue day and never rewritten; the read shows only the one issued the Grenada day before its target, beside ours, never in its place, and compares bias, MAE and RMSE of the maximum (signed error, forecast minus observed; no minimum until its hourly values are read, 18:00 to 07:00) over the days both have. Fixed host, streamed capped download, redirects off, `isfinite` checks, feed `open_meteo` in `FEEDS`.
- ECMWF (#2426): IFS 0.25 degree as JSON from the same Open-Meteo endpoint (`models=ecmwf_ifs025`, source `ecmwf-ifs025`), so no GRIB or new dependency. Job `fetch_ecmwf_reference_forecast` 22:05 UTC, off unless `ECMWF_ENABLED` and `OPEN_METEO_ENABLED` (same host, same licence question). Read fields `ecmwf_reference` on the day and the summary, built like the Open-Meteo ones; feed `ecmwf_ifs`.
- Not built yet: other reference models, native ECMWF open data (GRIB), more stations, other lead times and products, probability scores.
- Screen: `apps/web/gaa-admin/src/app/(admin)/forecast-verification` (client page, summary and daily table; a missing value prints "No value", never zero).

## TAF verification

Method, differences from the 2007 workbook, and limits: `docs/operations/taf-verification.md`.

- `taf/` is pure (no database, network, clock or FastAPI) and is also used by `scripts/verify_tafs.py`: `conditions.py` (categories, report reading), `timeline.py` (five minute slots, variability), `groups.py` (TEMPO, PROB), `score.py` (counts, persistence), `accuracy.py` (ICAO ranges and shares, on the exact values in `conditions.Exact`).
  `taf_service.score_texts` scores twice: the second time without light rain, for `moderate_rain` only. TAFs are read by the platform reader `src/iwxxm/taf.py`; do not write a second one.
- `taf_service.py` turns counts into `schemas_taf.py`; computed on request, nothing stored, scoring runs in a worker thread, one at a time per process and with the main database session released, 10 requests a minute and one running or waiting score per account (429). A cancelled request keeps its place until its thread is done.
- Results are given by the month, never for one TAF: `taf_service.period` takes one whole calendar month whose last TAF has ended, and `MIN_TAFS` (10) is the least for the month (422), for every start hour when one is asked for (422), and for each element, start hour and choice of groups (`score.Result.withhold`). Do not widen the period, lower the number, add a finer filter or show a single TAF's score without the owner's decision.
- The last report before a TAF comes from `score.SentReport` (its own time and when it was sent), never from the slots, which are filled backwards across a gap. A report without a known issue time (`ReportText.issued_at` is `None`) is never what a forecaster knew. TAF and last report are counted together (`score.Versus`), only where both can be verified.
- An FM group ends every group written before it. A report that says nothing (NIL, slashes only, unreadable) ends the report before it, but never replaces one of the same time that says something.
- The scorer reads TAFs with `any_weather=True` (every weather group of the coding rules, as on the desk); the IWXXM encoder stays with the WMO codes it can name. Weather that the rules forbid (`aviation_rules.is_allowed_weather`: MIRA, VCRA) is unknown weather in a TAF and in a report: only the other elements of that group are scored.
- Only the caller's organisation's original TAFs, as issued; amendments are never scored and never remove the original. A TAF is never scored before its issue time.
- Never add results by forecaster: that is staff data and needs the owner's decision first.
- What a report leaves out is unknown, never fair weather; an unreadable TAF or report is counted as unreadable, never guessed at; too many TAFs or reports are refused, never cut short. No weather database is a 503, not an empty score.
- For every element justified + should be prevailing + benign + hurt = TEMPO slots (`test_taf_scoring.py`).

## Tests

`tests/forecast_verification/` (`test_scoring.py` pure, `test_sources.py` real weather and register databases, `test_service_and_route.py`; TAFs: `test_taf_scoring.py` pure, with the manual's examples and real TGPY messages, `test_taf_accuracy.py` pure, with Hong Kong's worked example, `test_taf_route.py` route and sources, `test_verify_tafs_script.py`).
