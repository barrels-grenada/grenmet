---
name: api-change
description: "Use when editing apps/api/fastapi/src/**/router.py, routes.py, schemas.py or routers/, or when a web app needs a field or endpoint that @barrelsgd/api-client doesn't have yet. Propagates a FastAPI route or schema change to the generated TypeScript client and API docs."
---

# FastAPI Contract Change

This is the procedure the repo's own Blast-Radius Gate table names in one
cell ("A FastAPI route or schema → regen `openapi.json` → `pnpm
generate:api-client` → `pnpm check:drift`; `docs/api/contracts.md`") — this
skill is that cell, spelled out. `packages/api-client/src/gen/` is on the root `AGENTS.md` Never
list (mechanically blocked by `.claude/hooks/protect-files.mjs`) — you cannot hand-edit
around this procedure even if it would be faster.

## When this applies

Any edit under `apps/api/fastapi/src/**/router.py`, `routes.py`, `schemas.py`,
`schemas/`, or `routers/` (the same file patterns
`scripts/guardrails/check-blast-radius.mjs` treats as FastAPI contract files),
or `apps/api/fastapi/src/main.py`. Also applies in reverse: a web app needs a
field or endpoint `@barrelsgd/api-client` doesn't expose yet.

Compatible route and OpenAPI changes required by an authorized task can proceed
with the complete procedure below. Ask first for breaking contracts, widened
public access or permissions, or work outside the authorized scope, as defined
in `AGENTS.md`; do not request existing session authorization again.

## Procedure

1. **Make the FastAPI change** (route, schema, or model) in
   `apps/api/fastapi/src/`.
2. **Regenerate `openapi.json`** (from `apps/api/fastapi`):
   ```bash
   PROJECT_NAME='Barrels Grenada' uv run --frozen --package fast-back python -c "from src.main import app; import json; json.dump(app.openapi(), open('openapi.json', 'w'), indent=2)"
   ```
3. **Regenerate the TypeScript client** (from repo root):
   ```bash
   pnpm generate:api-client
   ```
4. **Verify no drift**:
   ```bash
   pnpm check:drift
   ```
   A failure here means step 2 or 3 was skipped or produced something
   inconsistent — fix forward, don't hand-edit `packages/api-client/src/gen/`
   to make drift-check pass.
5. **Regenerate the route list** with `pnpm generate:api-routes`, and **update
   `docs/api/contracts.md`** when the change removes a route, adds a public,
   webhook or unversioned route, changes a route's authentication, breaks the
   contract, or touches a route the document already describes.
   `pnpm guardrails:staged` names the reason when the document is needed.
6. **Update every consumer** of the changed types/endpoints across the web
   apps — grep for the generated hook/client function name
   (`@barrelsgd/api-client`'s generated names follow the FastAPI
   operation ID). This is the Blast-Radius Gate step; `pnpm guardrails:staged`
   only checks that the contract-file change and a client regen both happened,
   not that every consumer was updated.
7. **Run the fast CI-only checks locally** (seconds, no Docker) so they do not
   fail only in CI:
   - Any `schemas.py` edit: from `apps/api/fastapi`,
     `uv run --frozen --package fast-back pytest tests/test_schema_datetime_guard.py -q`.
     A new `dict[str, Any]` or `dict[str, str]` field fails it; prefer a typed
     model, and add a `MAP_TYPE_EXEMPTIONS` entry only for genuinely opaque data.
   - A new `GET` route: from `scripts/monitoring`,
     `python3 -m unittest test_contract`. It fails until the path is in
     `sweep.approved` (read-only, no side effects) or `sweep.skip` in
     `scripts/monitoring/contract-checks.json`. That file needs the Security
     review line for the head before an agent merges the PR.
8. **On a merge conflict in `packages/api-client/src/gen/`** (usually `index.ts`),
   never hand-merge: take dev's side, then regenerate:
   `git checkout --theirs packages/api-client/src/gen && pnpm generate:api-client && git add packages/api-client/src/gen`
   (`--theirs` is dev when you are merging dev into your branch; in a rebase it
   is your side, so use `--ours`). If `openapi.json` conflicted too, take dev's
   side first (`git checkout --theirs apps/api/fastapi/openapi.json`) and
   regenerate it with the env block of "Generate OpenAPI schema" in
   `.github/workflows/ci-api.yml`, then run the client command above, then
   `pnpm generate:api-routes`. Finish with `pnpm check:drift` and commit the
   merge. `node scripts/agents/merge-dev.mjs` does all of this for you.
9. **Commit `openapi.json` and the generated client changes together** (per
   `docs/api/contracts.md`) — never split them across commits.

## Verification

Run these through `~/.local/bin/heavy`, within its `HEAVY_SLOTS` limit.

- `pnpm check:drift` passes.
- `pnpm type-check` passes (a removed/renamed field surfaces here across every
  consuming app).
- `pnpm guardrails:staged` passes (checks the contract-file/client-regen
  pairing mechanically).
- Every consumer found in step 6 is updated, or explicitly reported to the
  user under the root `AGENTS.md` Ask first rules if it's outside what was asked.

## What NOT to do

- Don't hand-edit anything under `packages/api-client/src/gen/` — it's
  on the Never list and mechanically blocked.
- Don't regenerate the client without first regenerating `openapi.json` — the
  client would just re-encode the stale contract.
- Don't skip `docs/api/contracts.md` for a breaking change because "the code
  is the source of truth" — the doc is what the next agent (or the next
  session of you) reads before touching this surface again.
