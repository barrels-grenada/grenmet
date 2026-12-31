# Operations app reference

**Status:** Active reference  
**Owner:** Barrels  
**Last updated:** 2026-12-29

How the airport screens of `apps/web/ops` work, moved out of its `AGENTS.md` so agents load
them only when they work on that screen. The AGENTS.md keeps the rules. Paths without a
folder are files in `apps/web/ops/`. Keep this file current in the change that alters the
behaviour.

## Airport screens

- Safety (#1873, module `cases`, programme `safety`): `/<org>/safety`, `/safety/new` (`?incident=<id>`) and `/safety/<programme>/<id>`. Pages read through `src/lib/safety/load.ts`; `hasSafety` decides menu, Now card and incident section. New reports post to `/api/org/<org>/safety/new` through its own handler. Changes to existing reports use `CHANGES` in `src/lib/safety/changes.ts` and post to `/api/org/<org>/safety/<programme>/<id>/<change>`. `SafetyForm` sends `seen` (`seenPrint`, one part of the issue, so two people can write different parts): the server reads the issue again, compares that part and sends the fresh `updated_at` as `expected_updated_at`. When the part changed, nothing is written; a form with text gets `again` (what it says now, `standing.ts`), a decision must be read anew. A new change needs its row, its `seen` part and a refusal sentence in `refusals.ts`; never show FastAPI's own sentence. No issue text in an address, browser title, cookie or log. Buttons follow `Rights` (`GET /me`), `can_verify` and `can_decide`; order, filters, lateness and "what waits for me" come from FastAPI, never from date arithmetic here.
- Inspection setup sends the form's request ID as the idempotency key for new checklists and plans. A plan change, pause or resume sends the plan's `state_key`. Finding check buttons follow `can_solve` and `can_mark_not_solved` from FastAPI.
