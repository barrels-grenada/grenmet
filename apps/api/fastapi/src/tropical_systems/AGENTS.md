# tropical_systems AGENTS.md

Slice of the wxproducts split (#3001, parent #2873). Product module, tier `high`.

## Owns
- The tracked tropical systems: `service.py` (identity, derived entries, rebuild, edits, public reads), `router.py` (`/wxproducts/tropical-systems*` and `/wxproducts/public/tropical-systems*`), `schemas.py`, `transitions.py` (active/closed lifecycle), `dependencies.py` (outlook author check); tests `tests/tropical_systems/`. URLs, tag `wxproducts`, schema names and operation ids are unchanged (`API-Contract: unchanged`).
- Edits need one key per action (`required_system_keys`: `wxproducts.systems.manage/.merge/.close`, create `.create`, #3424) on top of outlook access. The four keys stay declared in the wxproducts manifest, so they exist whether or not this module is mounted; a rename of a key is a separate change.

## Data
- Keeps using the wxproducts database and its Alembic history (`src/wxproducts/migrations`, tables `tropical_systems`, `tropical_system_entries`, `tropical_system_changes`, migrations 0003 to 0006). Splitting the history is out of scope. The models live in the kernel (`src/weather_models.py`, re-exported by `src/wxproducts/models.py`) because wxproducts' migration environment and its other tables share one metadata. The change trail is append-only by trigger and stores the user id only.
- The session is the neutral weather session in `src/alert_sources.py` (installed by wxproducts); no weather database means 503, as before.

## Boundaries
- Imports no product module (ADR-0077), not wxproducts and not nhc. Shared pieces moved to the kernel: guidance models (`src/guidance_schemas.py`, re-exported by `nhc/schemas.py`), `ProductValidationError` (`src/exceptions.py`), `local_time` (`src/utils/timezones.py`), the weather tables.
- Meets wxproducts only through `src/outlook_hooks.py`: `hooks.register()` (manifest `registrations`) installs the recorder wxproducts calls inside the transaction that saves an outlook revision (`service.record_revision`: writes the entries, refuses a bad link, speed or closed system with 422); wxproducts installs `current_outlook` (`wxproducts/outlook_source.py`) so the public tracker lists what the published outlook lists.
- Left out of `DOMAINS`, wxproducts still starts and passes its tests: outlooks save with no tracked-system entries and the tropical routes are absent (404).
- Mounted between `wxproducts.wxproducts_tail` and `wxproducts.wxproducts_end` in `MOUNT_ORDER` to keep the OpenAPI path order.
- Left in wxproducts: the outlook product itself (write, validate, publish), `guidance.py`, the permission keys.
