# forecasts AGENTS.md

Slice of the wxproducts split (#3001, parent #2873). Product module, tier `high`.

## Owns
- The public forecast: `service.py` (`select_forecast`, `load_forecast`: five periods from the published land forecasts and the newest evening outlook, one server clock), `router.py` (`GET /wxproducts/public/forecast` and `GET /wxproducts/public/sector-outlook`), `schemas.py` (`PublicForecast`, `SectorOutlook` and their parts), `newsletter_source.py` (the forecast lines of the daily newsletter, installed with `newsletter.set_forecast_source`; it leaves out a day whose summary starts with SAMPLE DATA, see `scripts/seed_sample.py`). URLs, tag `wxproducts`, schema names and operation ids are unchanged (`API-Contract: unchanged`).
- The alerts in force: `advisories.py` (`snapshot` copies the CAP warnings and GMS bulletins in force into a forecast when it is saved or previewed; `sector_outlook` joins them with their sectors for Plan your week). Tests `tests/forecasts/`.

## Data
- No tables. It reads the wxproducts database through `src/published_products.py` (the products in force, as `PublishedIssue`, and the weather session) and CAP warnings through `src/advisory_sources.py`.

## Boundaries
- Imports no product module (ADR-0077), not wxproducts and not cap. Product-free parts live in the kernel: `src/published_products.py` (hook, `PublishedIssue`, `is_current`), `src/advisory_snapshot.py` (capture hook, `parse`, `is_all_clear`, `ITEM_LIMIT`), `src/product_presentation.py` (display tiles shared with the PDF sheets), `src/weather_units.py`, `src/synop_codes.py`, `src/product_values.py` (`ProductKind`, `ISSUE_HOURS`, `period_values`), `ProductFeedError` in `src/models.py`.
- Meets wxproducts only through those hooks: `hooks.register()` installs the capture wxproducts calls before it saves or previews a forecast (`advisory_snapshot.capture`); wxproducts installs the published source and session (`wxproducts/published_source.py`).
- Left out of `DOMAINS`, wxproducts still starts and passes its tests: forecasts are saved without an `advisories` value (like those saved before it existed), the two public routes are absent (404) and the newsletter has no forecast lines.
- Mounted between `wxproducts.wxproducts` and `wxproducts.wxproducts_drafts` in `MOUNT_ORDER` to keep the OpenAPI path order.
- Left in wxproducts: authoring, validation, the PDF sheets (`forecast_pdf.py`, which prints the stored snapshot), `guidance.py`, and `verification_source.py`.
