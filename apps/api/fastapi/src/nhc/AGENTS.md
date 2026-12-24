# nhc module: agent context

**Owner:** GMS (tropical weather workspace). Barrels maintains the code. Split out of `wxwatch` (#2997, slice of #2873). Layer: product (`src/module_layers.py`), tier high.

Files: `router.py` (`/api/v1/wxwatch/nhc/*`, tag `wxwatch-nhc`), `service.py` (reads, durable pull/point requests, prefill, source checks), `schemas.py`, `marine.py` (marine zone text parsing), `importer.py` (archive import), `worker.py` (own ARQ worker `arq src.nhc.worker.NhcWorkerSettings`, queue `grenmet:nhc`, compose service `nhc-worker`), manifest `register.py` (mount `nhc.nhc`, no jobs). URLs, tag and table names are unchanged.

## Invariants
- Only the dedicated NHC worker collects/imports. Its dispatcher drains persisted WxWatch pull/point requests only; never install automatic NHC collection. Preserve archive locking, conditional requests, bounded downloads, coalescing and recoverable leases.
- Meteorological times remain separate from retrieval/check times. Source editions and assets are immutable; failed pulls retain previous successful data.
- Data: no tables of its own. The `archive_nhc_*` tables stay in the wxwatch archive database and Alembic history (`wxwatch/migrations`, `0005_nhc`, `0007_nhc_workspace`); moving them is a schema change, out of scope.
- No product imports (ADR-0077, #2873). The archive (session, `NHC_ROOT`, database URL, graphics) is `wxwatch`'s, reached through the kernel `src/weather_archive.py`; record IDs are `src/archive_identity.py`; the author dependency is `src/baseline/product_author.py`. `wxproducts` asks for the source check through `src/guidance_sources.py` (registered by `guidance_provider.py`). The importer still writes the shared `archive_*` tables; `wxwatch/alerts.py` and `gms_sweeps.py` only read NHC tables. The import test does not see either table link.
- Leaving `nhc` out of `DOMAINS` still starts `wxwatch` and passes its tests.

## Tests
`tests/nhc/` (flow, import, marine, marine guidance, workspace, module manifest); worker schedule in `tests/worker/test_nhc_schedule.py`.
