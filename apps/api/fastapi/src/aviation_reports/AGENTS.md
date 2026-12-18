# aviation_reports AGENTS.md

First slice of the wxproducts split (#3001, parent #2873). Product module, tier `high`.

## Owns
- `POST /wxproducts/aviation/drafts/validate` (`router.py`): coded METAR/SPECI/TAF check, advisory only, nothing saved or transmitted. URL, tag `wxproducts`, schema names and the `wxproducts` permission/product-access rule are unchanged (contract identical).
- `aviation_rules.py` (pure coding rules) and `aviation_changes.py` (SPECI App. 3 2.3 and TAF App. 5 1.3 criteria); tests `tests/aviation_reports/`. Rules and gaps: `docs/operations/eregister-wmo-conformance.md`.
- Access: `dependencies.require_aviation_author` (desk's per-kind access from `baseline.product_access`, kind `aviation`). No database of its own and none read.

## Boundaries
- Imports no product module (ADR-0077), not wxproducts. `AuthoringError` lives in `src/models.py` so both modules share it.
- `schemas.AviationValidationRequest` repeats the fields of `wxproducts.schemas.AviationContent` (the draft body) until the aviation drafts move here.
- Mounted after `wxproducts.wxproducts` and before `wxproducts.wxproducts_tail` in `MOUNT_ORDER` to keep the OpenAPI path order.
- Left in wxproducts for later slices: aviation drafts (routes, `AviationDraft` models, migrations 0007/0008, account deletion), tropical systems, climate, forecasts. The wxproducts database and Alembic history stay in `src/wxproducts`.
