# AGENTS.md

Canonical instructions for every coding agent in this monorepo (Codex, Claude
Code, and others). Do not create `CLAUDE.md` files; Claude Code reads
`AGENTS.md` natively when none exists.

**Project:** Barrels Grenada is the software company. Grenada Airports
Authority (GAA) is a client organisation; Grenada Meteorological Service (GMS)
is its meteorological department. Neither is a Barrels product. This
pnpm/Turborepo monorepo holds Next.js 16 / React 19 web apps, a FastAPI
(Python 3.14) modular-monolith API, shared packages, and GMS operational
tooling.


## Instruction map — read the nested file before editing its directory

| Path | Covers |
| --- | --- |
| `apps/api/fastapi/AGENTS.md` | FastAPI conventions, testing, OpenAPI contract |
| `apps/api/fastapi/src/<domain>/AGENTS.md` | Owners: auth, analytics, hr, cap, wxproducts, wxwatch, nhc, audit, notifications, operations, subscriptions, contact_forms, feedback, organisations, flights, models_guidance, storage, billing, worker, eregister, janitorial, transport, events, stores, baseline, environmental, almanac, push, rewards, rewards_social, rewards_gamification, bookings, webhooks_out, contacts, payments, feature_flags, hazard_library, content_distribution, ticketing, commerce, staff, app_waitlists, aviationmet, aviation_reports, climate_bulletins, tropical_systems, forecasts, opspicture, salesbus, forecast_verification, iwxxm |
| `apps/api/fastapi/src/ticketing/AGENTS.md` | Ticketing: Barrels Events Scanner (ADR-0076) |
| `apps/web/<app>/AGENTS.md` | account, admin, auth, bookings, cap, cms, docs, elections, events, gaa-admin, games, gms, gmsdash, hr, mbia, ops, signal |
| `apps/web/barrels/AGENTS.md` | barrels.gd, becoming Grenada's app store (#2475) |
| `apps/web/babydoll/AGENTS.md` | Babydoll Beauty Bar client website (Next.js, Cloudflare Pages) |
| `apps/web/commit/AGENTS.md` | Commit, the Barrels engineering blog (one post per release; static, Cloudflare Pages) |
| `apps/pwa/<app>/AGENTS.md` | Phone apps on `packages/pwa-kit` (`pnpm new:pwa`; script `dev:pwa:<app>`): Events Scanner (ticket scanner, directory `printix` until renamed to `events-scanner`, ADR-0076; 3064), shopkeeper, salesbus, janitor |
| `packages/bookings-web/AGENTS.md` | Public booking flow (slot picker, booking form, manage-booking, Turnstile) used by the bookings app; host owns server calls |
| `packages/<pkg>/AGENTS.md`, `tests/kit/AGENTS.md` | api-client, auth, bookings-web, email-templates, gms, pwa-kit, theme, ui; shared Playwright kit |
| `docs/playbooks/full-stack-feature.md` | End-to-end: model → migration → route → OpenAPI → client → UI → tests |


## Commands

```bash
pnpm install  # dependencies
pnpm start  # Docker services (Postgres, Redis, FastAPI, worker) — HOST ONLY
pnpm dev:web:<app>  # one app's dev server, HOST ONLY; ports in docs/ports.md
pnpm verify:changed  # only the gates this diff needs (--dry-run to list; --full adds fuzz)
pnpm fix:changed  # formats dirty files; in shared checkouts use `pnpm exec ultracite fix <owned-files>`
pnpm type-check  # TypeScript across all packages
turbo run test --filter=@barrelsgd/<package>  # one package's tests
pnpm generate:api-client && pnpm check:drift  # regenerate the client; drift fails CI
```

FastAPI commands (pytest, alembic, `./scripts/lint.sh`, devcontainer env prefix, `openapi.json` regeneration): `apps/api/fastapi/AGENTS.md` and the `api-change` skill.

## Always

- Check cheaply locally, let GitHub CI run the heavy gates (it is the gate that counts): format and lint touched files, run the tests of the code you changed, grep every importer and callsite of changed symbols, finish every affected layer, then push. `pnpm verify:changed` only for work you are not pushing; blast-radius table: `docs/agents/workflow.md`.
- Backend logic lives in Python (FastAPI); the only TypeScript backend is the Payload CMS (`apps/web/cms`). Next.js route handlers validate, proxy or render only. Code conventions: `docs/agents/code-conventions.md`.
- Every `org`/`admin` route uses `require_permission(current_user=…, permission_key=…)` with a key registered in `src/auth/permissions.py`; routes follow the ADR-0025 zones (`public`/`me`/`org`/`admin`).
- API types, fetch clients, hooks and Zod schemas come only from `@barrelsgd/api-client`; never hand-write a FastAPI response type.
- Never put personal data in Sentry and never import `@sentry/nextjs` in a shared package (ADR-0037).
- Failure budget: if the same check fails twice on the same error, stop editing, report the raw output and your proposed fix, then wait (routines: mark the run record `blocked`).
- Before building, state the task contract: deliverable, constraints, non-goals, acceptance check (skip for one-line fixes). New features and significant logic changes ship with tests in the same task.
- Follow existing patterns; before a new pattern, library or abstraction state the problem, why the existing approach falls short, and the tradeoffs.
- GAA is the client, GMS its meteorological department. Barrels Grenada owns the software; GAA and GMS own their data and Barrels processes it (ADR-0033); GAA keeps its marks and `Owner: GAA/GMS` docs. The repo is public: private and personal data go in `/private/`; business strategy, pricing and the non-engineering roadmap are not kept here (move them out of the repo; never archive them here). Docs describe `dev` as it is: fix a stale doc in the PR that changes the behaviour, and move a finished or superseded doc to `docs/archive/` (see its README) instead of deleting it.
- Confirm the environment with a cheap check (host vs devcontainer, which Docker daemon, port or config file) before acting on a setup theory. `pnpm start` and `pnpm dev:web:*` run on the host only.
- Lead with the answer or next step in plain language, keep responses short, teach one concept at a time with a hands-on command, apply user corrections immediately and record lasting rules in the relevant doc or `AGENTS.md`.

## Ask first

- Work outside the task or domain the user has authorized. The requested outcome is the scope: related source, tests, contracts, generated artifacts, docs and additive migrations are included; respect explicit file limits. Existing session authorization counts.
- Adding an npm package not in the `pnpm-workspace.yaml` catalog, or any Python dependency.
- Modifying `turbo.json`, `biome.jsonc`, or any `tsconfig*.json`.
- Destructive schema or data changes, breaking API changes, or widening public access or permissions.
- Cross-project architecture changes or business-policy decisions the repository and session do not resolve.

## Never

- Merge to `staging` or `main`, publish releases, deploy to production, change secrets, spend money or delete anything without the owner's explicit authorization.
- Push to `dev`, `staging` or `main`, push tags, delete remote branches, force-push, bypass hooks, or run destructive git commands (blocked by `.claude/hooks/block-dangerous-git.mjs`).
- Write `.env*` files or hand-edit `packages/api-client/src/gen/` (blocked by `.claude/hooks/protect-files.mjs`).
- Implement a review-only or planning-only request before the user authorizes implementation.
- Use Prettier or ESLint; Biome/Ultracite through `pnpm fix` is the only formatter and linter.

## Git, parallel agents and handoff

- **Factory flow:** agents automate everything through the merge into `dev`; the owner's first approval is production. Work in a worktree per task, push the task branch, open a PR into `dev` and merge it yourself once CI is green on its head and a fresh-context review has no open blocking finding (procedure: `docs/agents/workflow.md`; merge: `node scripts/agents/land.mjs <num> --merge --head <full reviewed sha>`). Every PR needs a clean `security-reviewer` pass (owner, 11 Dec 2026); `risk:high` and agent-rules PRs also name that `security-reviewer` pass in the body. Skills, role briefs, `docs/agents`, guardrail tests and this file also merge once the body has `Security review: no open findings (<reviewer>, <sha>)`, then a phone alert to the owner, also for a PR left unmerged, naming the blocker. Enforcement files (hooks, settings, `.codex`, Codex rules, `.github`, rulesets, `.husky`, `package.json`, guardrail scripts) are owner-merge; agents never edit hooks, settings or Codex rules. The hook enforces this. `promote-staging.yml` cuts `dev → staging` on a schedule (times that run today: `docs/agents/workflow.md` → Staging and production); agents never open or merge that PR by hand nor arm auto-merge; production ships on the owner's one approval per window (two a day), asked in a release summary (`docs/scrum.md` → Release). Scheduled build routines are not connected (`docs/agents/routines.md`); the advisory review and audit workers do run on a timer (`docs/agents/review-worker.md`).
- Never hand-merge `openapi.json` or `packages/api-client/src/gen/`; regenerate both.
- No `Co-Authored-By` trailer on commits (owner rule).
- Read the newest `SESSION_LOG.md` entries (the SessionStart hook shows them) before assuming a task is untouched; append one entry after meaningful work. Read-only reviewers write nothing, including session logs (this overrides `docs/agents/workflow.md`); the author records the review outcome. Run the `file-friction` skill if you worked around anything. Tools, MCP servers, plugins: `docs/agents/tool-usage.md`.
- Skills first: `api-change` for FastAPI contract changes, `gaa-admin-change` before `apps/web/gaa-admin`, and check `.claude/skills/` before improvising CI triage, pre-merge (`land`), release or diagnosis. Skill standard: `docs/agents/skill-standard.md`.
- Issues: `gh` on `barrels-grenada/grenmet`; put `Fixes #N` in a commit message (it closes the issue on reaching `dev`). Labels: `docs/agents/triage-labels.md`; domain language: `docs/agents/domain.md`.
- Sub-agents: use the `team-roles` skill for role-spanning work or a fresh-context review (`docs/agents/roles.md`); otherwise delegate only when asked, passing the relevant nested `AGENTS.md` paths.

Design: read the lane spec `docs/design/<lane>.md` before building UI; style with the lane's tokens only (`docs/agents/extended-rules.md`). Figma is not linked; never ask for a Figma URL.

## Where to Look

| I need to understand… | Read… |
| --- | --- |
| Product principles (read before designing a screen or route) | `docs/PRODUCT.md` |
| Monorepo structure, auth flow, architecture | `docs/technical-overview.md` |
| Building a feature end to end | `docs/playbooks/full-stack-feature.md` |
| Frontend / FastAPI development and testing | `docs/web/development.md`, `docs/api/development.md` |
| Code conventions (frontend, backend, errors, telemetry) | `docs/agents/code-conventions.md` |
| Agent workflow, git, blast radius, hooks | `docs/agents/workflow.md` |
| Everything else (env, ports, deployment, security, ADRs, design, HR, agent docs) | `docs/agents/where-to-look.md` |
