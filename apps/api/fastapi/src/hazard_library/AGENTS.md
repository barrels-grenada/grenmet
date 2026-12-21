# hazard_library

Platform module (ADR-0077), split out of `cap` (#3002). Owner: GMS operational service (warnings); Barrels maintains the code. GMS policy (`levels.py`) and the matrix lookup (`matrix.py`): read the "GMS policy" rule and the read-before-you-change table in `src/cap/AGENTS.md` first.

Owns: the CAP code lists, the hazard profile table `cap.hazard_profile` and its schemas, the GMS colour rules, the approved-library lookup, and the append-only hazard profile versions with their review. Routes `/api/v1/cap/hazard-profiles` (list), `/{key}/versions` (save) and `/{profile_id}/approve`, plus the read-only impact-based matrix `/api/v1/cap/ibf/matrix` and `/suggest`, tag `cap`; paths and tags are the CAP contract, so a rename changes `openapi.json`.

| File | Holds |
| --- | --- |
| `cap_codes.py`, `levels.py`, `schemas.py`, `models.py`, `matrix.py` | code lists, colour rules, profile and matrix schemas, the table, the approved-library lookup |
| `profiles.py` | list, save a version (optimistic `base_version`), approve (second reviewer, complete definition), `approval_errors`, `read_for_draft` |
| `router.py` | the three profile routes |
| `ibf_suggest.py`, `ibf_router.py` | (the router is included by `cap/router.py`, which keeps `openapi.json` path order) the impact-based matrix and the colour and starting wording for a likelihood and impact (grid in `src/utils/risk_matrix.py`); access is `cap.alert.read` or authority to author the kind |
| `transitions.py` | `PROFILE_TRANSITIONS` (DRAFT to APPROVED), `profile_is_usable`; no DB access |
| `exceptions.py` | `ProfileStateError` (409), `ProfileValidationFailedError` (422) |
| `register.py` | manifest: mounts the profile router just before `cap.cap` (keeps `openapi.json` path order); declares `cap.library.manage` and `cap.library.approve` |

Rules:
- Permission keys stay `cap.alert.read`, `cap.library.manage`, `cap.library.approve` (`cap.library.*` declared in this module's `register.py`, `cap.alert.read` in `cap/register.py`); a new key needs the owner first.
- `cap` keeps no re-exports of the library: import `src.hazard_library` directly.
- Never import `cap` or any product. `cap/profile_draft.py` (starting an alert draft, `POST .../{profile_id}/draft`) calls `profiles.read_for_draft` and raises its own CAP errors; this module never reads CAP alerts.
- Approving a profile never issues an alert. A version is never edited; a change is a new version.
- The router carries `tags=["cap", "cap"]` because the routes were tagged twice before the move and `openapi.json` keeps both.
- Left out of `DOMAINS` and `MOUNT_ORDER`, the profile routes are not mounted and `cap` still starts and passes `tests/cap`. Only the profile routes stand alone without `cap`: the IBF routes are included from `cap/router.py`, so leaving `cap` out removes them.
- Tests: `tests/hazard_library/` (`test_ibf.py` for the matrix and suggestion, `test_library_table.py` for the table and DDL, lifecycle table, persistence, HTTP contract); the draft tests are `tests/cap/test_profile_draft.py`.
