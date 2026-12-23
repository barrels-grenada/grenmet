# aviation_reports AGENTS.md

First and fourth slices of the wxproducts split (#3001, parent #2873). Product module, tier `high`.

## Owns
- `POST /wxproducts/aviation/drafts/validate` (`router.py`): coded METAR/SPECI/TAF check, advisory only, nothing saved or transmitted. URL, tag `wxproducts`, schema names and the `wxproducts` permission/product-access rule are unchanged (contract identical).
- The coding rules are the platform's: `src/iwxxm/aviation_rules.py` and `aviation_changes.py` (shared with the TAF desk, #4102); this module owns only the route. Rules and gaps: `docs/operations/eregister-wmo-conformance.md`.
- `GET /wxproducts/observations` (`router.observations_router`, `observations.py`, `observation_service.py`): read-only SYNOP/METAR/SPECI view over the wxproducts database tables `synop_observations` and `aviation_observations`; staff access is any desk product kind (`dependencies.require_product_author`, same rule as wxproducts `get_author`). It reads the weather session through the kernel hook `src/alert_sources.py` (`WeatherSessionDep`, `open_weather_session`), which wxproducts registers, so this module imports no wxproducts code; no weather database answers 503. Mounted as `aviation_reports.observations` before `wxproducts.wxproducts` (where the route used to be first). Tests `tests/aviation_reports/test_observations.py`.
- `aerodrome_reports.py`: the source of aerodrome reports for incidents (#2888), registered from this manifest with `src/aerodrome_reports.py`; METAR/SPECI nearest a time through `observation_service`; none when no weather database is registered or readable. Test `tests/aviation_reports/test_aerodrome_reports.py`.
- `verification_source.py`: METAR and SPECI texts of an aerodrome for TAF verification (#4102), registered from this manifest with `src/verification_sources.py`; no weather database raises 503. Test `tests/forecast_verification/test_taf_route.py`.
- Access: `dependencies.require_aviation_author` (desk's per-kind access from `baseline.product_access`, kind `aviation`). No database of its own; the observations read the wxproducts database through the kernel session hook.

## Boundaries
- Imports no product module (ADR-0077), not wxproducts. `AuthoringError` lives in `src/models.py` so both modules share it.
- `schemas.AviationValidationRequest` repeats the fields of `wxproducts.schemas.AviationContent` (the draft body) until the aviation drafts move here.
- The validate route is mounted after `wxproducts.wxproducts` and before `wxproducts.wxproducts_tail` in `MOUNT_ORDER`, the observations route before `wxproducts.wxproducts`, to keep the OpenAPI path order.
- Left in wxproducts for later slices: aviation drafts (routes, `AviationDraft` models, migrations 0007/0008, account deletion), tropical systems, climate, forecasts. The wxproducts database and Alembic history stay in `src/wxproducts`.
