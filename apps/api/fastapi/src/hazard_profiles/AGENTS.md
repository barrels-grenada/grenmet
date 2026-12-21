# hazard_profiles

Platform module (ADR-0077), split out of `cap` (#3002). Owner: GMS operational service (warnings); Barrels maintains the code.

Owns: append-only hazard profile versions and their review. Routes `/api/v1/cap/hazard-profiles` (list), `/{key}/versions` (save) and `/{profile_id}/approve`, tag `cap`; the paths and tags are the CAP contract, so a rename changes `openapi.json`.

| File | Holds |
| --- | --- |
| `profiles.py` | list, save a version (optimistic `base_version`), approve (a second reviewer, complete definition), `approval_errors`, `read_for_draft` |
| `router.py` | the three routes above |
| `transitions.py` | `PROFILE_TRANSITIONS` (DRAFT to APPROVED), `profile_is_usable`; no DB access |
| `exceptions.py` | `ProfileStateError` (409), `ProfileValidationFailedError` (422) |
| `register.py` | manifest: mounts the router before `cap.cap` |

Rules:
- Permission keys stay `cap.alert.read`, `cap.library.manage`, `cap.library.approve` (declared in `cap/register.py`); a new key needs the owner first.
- Never import `cap` or any product. `cap/profile_draft.py` (starting an alert draft, `POST .../{profile_id}/draft`) calls `profiles.read_for_draft` and raises its own CAP errors; this module never reads CAP alerts.
- Approving a profile never issues an alert. A version is never edited; a change is a new version.
- Table `cap.hazard_profile` and the schemas live in `src/hazard_library` (platform). Writing that table from here is the one stated exception in ADR-0077 (amendment 21 Dec 2026).
- Left out of `DOMAINS` and `MOUNT_ORDER`, the three routes are not mounted and `cap` still starts and passes `tests/cap` (the draft route reads through the same function).
- Tests: `tests/hazard_profiles/` (lifecycle table, persistence, HTTP contract); the draft tests are `tests/cap/test_profile_draft.py`.
