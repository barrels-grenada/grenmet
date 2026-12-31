# Code conventions

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-06

Moved out of the root `AGENTS.md` (#2765) so it stays a map. The rules are
unchanged. Read this before writing frontend or backend code; the `designer`
and `api-engineer` briefs carry the same short list.



Frontend (full style rules in `.agents/rules/ultracite.mdc`):
- No `any` (use `unknown` and narrow); no `forwardRef` (React 19 `ref` prop).
- No `process.env` in app code: use the app's typed env module (`src/env.ts` or `src/lib/env.ts`; except `next.config.*`, `instrumentation.ts`, `sentry.*.config.ts`).
- Server Components by default; React Query only for client-side mutations and polling.
- `catalog:` for shared deps; `@/` path alias; UI primitives from `@barrelsgd/ui/components/ui/<name>`, `cn` from `@barrelsgd/ui/lib/utils`.
- Types, fetch clients, hooks and Zod schemas come from `@barrelsgd/api-client`; never hand-write a FastAPI response type.
- Browser tests (Playwright in `apps/**/e2e`, `tests/staging`): `getByRole`/`getByLabel` first, no `waitForTimeout`, `.only` or CSS/XPath locators, one tagged journey per file, fixtures over page objects; the rules and the guard are in `docs/testing.md`, "Writing browser tests".
- Let unexpected errors throw to `error.tsx`/`global-error.tsx`. If you catch and show a fallback, call `reportError(error, "<area>")` from the app's `src/lib/report-error.ts`. Never import `@sentry/nextjs` in a shared package; never put personal data in Sentry; internal user and organisation IDs are allowed (ADR-0037).

Backend (details in `apps/api/fastapi/AGENTS.md`):
- SQLAlchemy models in `models.py`, `src.models.BaseModel` schemas in `schemas.py`; never expose ORM models.
- Thin routers, logic in `service.py`, typed `AppException` subclasses; filter, join and paginate in SQL.
- Frontend-agnostic routes per ADR-0025: zones `public`/`me`/`org`/`admin`, kebab-case nouns, unique schema names, shared helpers (`src/utils/timezones.py`); `tests/test_api_conventions.py` enforces it.
- `require_permission(current_user=…, permission_key=…)` with every key in `src/auth/permissions.py`.
- No sync network calls in `async def`; background work goes to the ARQ worker.
- geonetcast runs devcontainer-first; never `uv sync --package geonetcast` on the host.
- Module names: a package is named for the one job it does, in snake_case. A module that manages a collection of records is plural (`contacts`, `bookings`, `payments`, `contact_forms`); a capability or mass noun stays as it is (`auth`, `billing`, `storage`, `audit`, `staff`). When two names could be confused, name the narrower one for what it holds (`contact_forms` for public website forms, `contacts` for an organisation's address book). Renaming a package keeps its URL prefix, OpenAPI tag and table names, so the public contract and the database do not change; update `src/domains.py`, `src/module_layers.py`, `src/model_registry.py`, `apps/api/fastapi/module-tiers.json` (the tier list; agent-mergeable unless it lowers a tier or adds a module below `high`) and the instruction map in the root `AGENTS.md` in the same change.

Design: read the lane spec `docs/design/<lane>.md` before building UI; each app styles with its own lane's tokens, Tailwind aliases or shadcn semantics (`--gm-*` for the GMS/GAA lanes); name new tokens in the PR. Figma is not linked; never ask for a Figma URL. Details, CI/CD and telemetry rules: `docs/agents/extended-rules.md`.

