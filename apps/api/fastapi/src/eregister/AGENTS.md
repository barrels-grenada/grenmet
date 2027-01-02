# eregister domain — agent context

**Owner:** GMS (manual meteorological observation register). Barrels maintains the code.

This file holds the invariants. How each feature works is in
[`docs/api/eregister-reference.md`](../../../../../docs/api/eregister-reference.md):
read the section for the area you change before editing it, and update that section in
the same PR.

- Separate database with its own Alembic history (`alembic.ini`, `migrations/`, never the main chain); session from `database.py`. The register and the application database cannot share a transaction, so audit rows are a separate commit (send-switch audit rows go before the register commit, #4263).
- Routes `/api/v1/eregister/*` with a strict envelope: station IDs trimmed, observation times timezone-aware (UTC in outputs). Related: ADR-0003, ADR-0032, `docs/data-architecture.md`.
- Changing issue or decoded shapes changes the API: regenerate `openapi.json` and the client.

## Invariants

- **78958 is eRegister's** (owner, 29 Nov 2026): eRegister is the source of truth and publishes it to WIS2; SURFACE does not publish under this identifier. Other stations are not registered, so their sends are refused. 78958 may only be renamed. Never seed or guess a WIGOS id; one is set once and never changed.
- **Sends are gated:** both sends need a valid BUFR check or a reviewer's per-record override (never the observer's own); WIS2 needs state `accepted`, email by default; WIS2 is never queued twice; the publish gate gives one claim per station hour. A station's send switch off (78958 is record only) refuses every send, and so does an hour before its `send_from`: every send path asks `stations.record_only`, and switching on requires the value. `eregister.missing_hours.recover` can publish to WIS2: grant it only to those trusted to publish.
- **Rejected observations:** stop queued email independently of restoring the original. The send check reads the register if the stop marker has yet to be written, and the sweep repairs a missed marker. A message already with the provider can finish. A failed attempt with an unknown outcome still counts when choosing an email correction label.
- **State changes go through `qc.py`** (`transitions.py` table). A correction supersedes the original; the original is never overwritten. Historical rows are never sendable; the only API route that makes one is the approval of an old hour, or of a correction of a historical row, by a second person (`old_hours.py`).
- **Encoders are pure and one-way:** `encoders/` never imports `rules`, `public`, `models`, SQLAlchemy or FastAPI (`tests/test_eregister_encoders_boundary.py`). eregister imports `src/iwxxm`, never the reverse. An encoder failure never blocks acceptance.
- **Workbook fields hold text only:** `value_types.check` refuses any other type on every way in, at approval and before a send; it never converts. Public reads leave out a stored value of another type or outside the possible range (`public.py`), and keep the rest.
- **Rules:** `rules.py` is pure; `error` blocks a save, `warning` never changes `valid`. Keep `public.py` decoders in step with `rules.py`. METAR/SPECI/TAF coding rules live in `iwxxm/aviation_rules.py`. The WMO-No. 306 source in `temp-files/` is never read at runtime. A change to a rule group in `rules.py` first moves that group to its own module, with no behaviour change (reference: Splitting `rules.py`).
- **Never invent data:** missing values stay empty or `None`, never 0; METAR availability is `null` because nothing records a METAR issue. The CL1 and daily importers save drafts only, refuse non-local databases without the owner's go, and any register staff member with the accept permission may accept the drafts. Real register sheets stay in gitignored `temp-files/` or `/private/`.
- **Advisory only:** value checks (`obs_qc.py`) and the AWC cross-check flag and never block or change an observation, state, send or gate. Delete `awc_crosscheck` rows before any `register_observations` row they reference.
- **Exports carry no personal data:** no user ids, observer initials, free text or anything email-shaped.
- **MetPy is a test oracle only:** never import it from `src/`; regenerate the fixtures after changing it.

## Read before you change

| Area | Reference section |
| --- | --- |
| `encoders/`, TAC, CSV, BUFR, IWXXM | Encoders; Encodings |
| `rules.py`, `public.py`, `derive.py`, station pressure amounts | SYNOP register rules; MetPy as the oracle |
| `obs_qc.py`, `qc_limits.py`, `missing_hours.py`, `recover.py`, `export.py`, permission keys, send switch | Value checks, missing hours, export, action keys and send switch |
| `transitions.py`, `qc.py`, `corrections.py`, `historical.py` | Register states; QC |
| `sends.py`, `publisher.py`, `deliveries.py`, `qms.py` | Send actions |
| `gate.py`, `store.py`, `registry.py` | Observation store and publish gate; Station registry |
| `old_hours.py`, `sheet_*.py` | Old hours |
| `cl1_import.py`, `daily_import.py`, `parallel_compare.py` | Hourly sheet import (CL1) |
| `awc.py`, `crosscheck.py` | Aviation Weather Center cross-check |
| `climate_indices.py`, `climate_public.py`, `climate_cache.py` | Climate indices |

Tests are `tests/test_eregister_*.py`; each reference section names its own.
