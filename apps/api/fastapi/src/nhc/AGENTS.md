# nhc module: agent context

**Owner:** GMS (tropical weather workspace). Barrels maintains the code. Split out of `wxwatch` (#2997, slice of #2873). Layer: product (`src/module_layers.py`), tier high.

Files: `router.py` (`/api/v1/wxwatch/nhc/*`, tag `wxwatch-nhc`), `service.py` (reads, durable pull/point requests, prefill, source checks), `schemas.py`, `marine.py` (marine zone text parsing), `importer.py` (archive import), `worker.py` (own ARQ worker `arq src.nhc.worker.NhcWorkerSettings`, queue `grenmet:nhc`, compose service `nhc-worker`), manifest `register.py` (mount `nhc.nhc`, no jobs). URLs, tag and table names are unchanged.

## Invariants
- Only the dedicated NHC worker collects/imports. Its dispatcher drains persisted WxWatch pull/point requests only; never install automatic NHC collection. Preserve archive locking, conditional requests, bounded downloads, coalescing and recoverable leases.
- Meteorological times remain separate from retrieval/check times. Source editions and assets are immutable; failed pulls retain previous successful data.
- Data: no tables of its own. The `archive_nhc_*` tables stay in the wxwatch archive database and Alembic history (`wxwatch/migrations`, `0005_nhc`, `0007_nhc_workspace`); moving them is a schema change, out of scope.
- It still imports the shared archive plumbing from `wxwatch` (session dependency, settings, database, `catalogue.identifier`) and the author dependency from `wxproducts`; those pairs are in `tests/snapshots/module_boundaries_allowlist.json` and should shrink when the plumbing moves to a shared module. `wxproducts` imports `nhc.schemas` and `nhc.service` (guidance). `wxwatch/alerts.py` and `gms_sweeps.py` only read NHC tables.
- Leaving `nhc` out of `DOMAINS` still starts `wxwatch` and passes its tests.

## Tests
`tests/nhc/` (flow, import, marine, marine guidance, workspace, module manifest); worker schedule in `tests/worker/test_nhc_schedule.py`.
