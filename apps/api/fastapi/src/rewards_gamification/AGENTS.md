# rewards_gamification module: agent context

**Owner:** Barrels platform (split out of `rewards`, #2995, slice of #2873). Layer: platform (`src/module_layers.py`), same as `rewards`. It imports `rewards` (ledger service, sources, dependencies); `rewards` does not import it, so leaving it out of `DOMAINS` still starts `rewards` and passes its tests (the venue check-in line of the summary then reads the ledger).

Files: `service.py` (was `rewards/gamification.py`), `router.py`, `schemas.py`, `models.py`, `exceptions.py`, `qr.py` (pure venue QR), `seed.py` (sample parish content), `rewards_source.py` (installs the venue check-in summary reader through the manifest's `registrations`), manifest `register.py` (mount `rewards_gamification.gamification`, schema `rewards`). It mounts before `rewards.rewards` so the OpenAPI path order is unchanged. URLs (`/rewards/...`), tag `rewards`, table names (schema `rewards`, migration `rewardsgame20261020`) and permission keys (declared in `src/rewards/register.py`) are unchanged.

Rules, tables, check-in and QR behaviour: see the "Earn sources, gamification and organisation views" section of `docs/api/rewards-reference.md`. `rewards_social` reads the check-in tables through this module.

Tests: `tests/rewards_gamification/test_gamification.py` and `test_gamification_migration.py`.
