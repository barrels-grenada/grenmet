# Contributing

This guide covers everything you need to contribute to the Barrels Grenada monorepo — branching, commits, what to run before you push, and the conventions the codebase enforces.

## Prerequisites

Make sure you have the full dev environment set up first. See the [Quick Start](README.md#quick-start) in the root README, then the [Technical Overview](docs/technical-overview.md) for how the pieces connect.

---

## Branching strategy

```text
main          ← production; protected; never commit directly
staging       ← pre-production; deploy target for staging environment
dev           ← integration branch; all feature work merges here first
feature/*     ← your working branch; always branch off dev
```

**Day-to-day flow:**

```bash
git checkout dev
git pull origin dev
git checkout -b feature/your-feature-name

# ... do your work ...

git push origin feature/your-feature-name
# open a PR → dev
```

Work lands on `dev` by pull request. `dev → staging` is promoted automatically and production on the owner's approval; never merge directly to `main` or `staging`. Agents follow `docs/agents/workflow.md`.

> **Workflow-trigger note:** the staging pipeline (`pipeline-staging.yml`) and
> everything it calls run from the **pushed ref**, so staging workflow changes take
> effect on the branch itself. The exceptions are `schedule`/`workflow_run`-triggered
> workflows (`backup-database.yml`, `smokeshow.yml`) and `workflow_dispatch` defaults —
> GitHub executes those from **`main`**, so promote changes to them before expecting
> effect.

---

## Commit messages

Use [Conventional Commits](https://www.conventionalcommits.org/):

```text
<type>(<scope>): <short description>

[optional body]
```

**Types:**

| Type | When to use |
|---|---|
| `feat` | New feature or capability |
| `fix` | Bug fix |
| `docs` | Documentation only |
| `refactor` | Code change with no behaviour change |
| `chore` | Dependency updates, config, tooling |
| `style` | Formatting (no logic change) |
| `test` | Adding or updating tests |
| `perf` | Performance improvement |

**Scope** is the app or package affected: `gaa-admin`, `gms`, `auth`, `ui`, `api-client`, `fastapi`, `ci`, etc.

**Examples:**

```text
feat(gaa-admin): add midday forecast PDF export
fix(auth): redirect loop when session cookie is missing
docs(env): document return-host allowlist
chore(deps): bump next to 16.1.2
```

Keep the subject line under 72 characters. Add a body when the why isn't obvious from the what.

---

## Before you commit

Before pushing, format what you changed and type-check (CI runs the full set):

```bash
pnpm fix:changed  # format changed files only (Biome via Ultracite)
pnpm type-check   # TypeScript across all packages
```

Use repo-wide `pnpm fix` only for deliberate broad formatting. Package-scoped
checks are useful during development; they do not replace the final workspace
type-check and affected tests:

```bash
turbo run check:fix type-check --filter=@barrelsgd/web-gaa-admin
```

If you changed FastAPI:

```bash
cd apps/api/fastapi
./scripts/format.sh
./scripts/lint.sh
```

**CI will fail** if either `pnpm check:ci` or `pnpm type-check` fail. Fix locally before pushing.

### Git hooks

`pnpm install` runs Husky's `prepare` script and installs the repository hooks.
If hooks are missing after an install, run `pnpm prepare`.

The pre-commit hook keeps commit-time checks staged and fast:

| Staged paths | Check |
|---|---|
| JS, TS, JSON, and CSS | Biome check and formatting through lint-staged |
| `apps/api/fastapi/**/*.py` | Ruff fixes and formatting |
| All staged paths | Blast-radius companion rules (`pnpm guardrails:staged`) |
| Staged Markdown and paths | Private-content check (`pnpm guardrails:private`): no knowledge-vault wikilinks, note frontmatter or folder layout |

The `commit-msg` hook re-runs the blast-radius check with your drafted message,
so a route refactor that leaves the contract unchanged can declare it with the
trailer `API-Contract: unchanged` (CI's OpenAPI regeneration check still
proves it).

lint-staged temporarily protects unstaged edits while it formats the staged
version, then restores those edits. The repository's nested
`apps/api/fastapi/.pre-commit-config.yaml` remains available to developers who
run the Python `pre-commit` tool directly.

For an intentionally partial local commit, bypass only the blast-radius rule:

```bash
SKIP_BLAST_RADIUS=1 git commit -m "wip: partial change"
```

This does not bypass Biome or Ruff. It has no effect on CI range checks.

The pre-push hook (`.husky/pre-push`) runs Biome on the files you push. Set
`PRE_PUSH_FULL=1` to add `pnpm check:ci`, `pnpm type-check` and the tests of
the changed packages. GitHub CI runs lint, type check and tests on every pull request; for PRs into `dev` the type check and tests cover affected packages only (`--affected`).
If the hook fails, fix it and push again.

### Blast-radius checker

Use the same checker directly when preparing a commit or pull request:

```bash
pnpm guardrails:staged
pnpm guardrails --base <base-sha> --head <head-sha>
pnpm test:guardrails
```

The checker blocks these incomplete changes:

- FastAPI routers, schemas, or `src/main.py` without a changed
  `openapi.json` and generated API client, or without `docs/api/contracts.md`
  when the change removes a route, adds a public, webhook or unversioned route,
  changes a route's authentication, breaks the contract, or touches a route the
  document already describes (the check prints the reason)
- A changed `openapi.json` without generated files under
  `packages/api-client/src/gen/`

Auth and shared UI changes print consumer-validation reminders. Auth validation
covers every app that depends on `@barrelsgd/auth`. (In gms, `AUTH_API_URL` is
the FastAPI weather-data base URL, not auth delegation.) Changes under
`apps/web/gaa-admin/src/app/(admin)/` print a reminder to check cap, hr,
wxwatch, wxproducts, and salesbus. FastAPI contract and migration changes require the generated client, API drift check, and domain tests. CI supplies the
mechanical enforcement available to the repository by requiring the full
type-check, test, and build jobs.

A failure names the rule, every triggering file, missing companion paths, and a
recovery command. Follow the reported action, stage or commit the companion
changes, and rerun the same checker command. If Git cannot resolve a supplied
SHA, fetch the base and head commits before retrying; comparison errors never
pass silently.

---

## Pull requests

- Open PRs against `dev`, not `main` or `staging`
- Keep PRs focused — one feature or fix per PR
- Fill in the PR description: what changed, why, how to test it
- Link any related issue if one exists
- Make sure the PR title follows the commit convention
- Open it with `node scripts/agents/pr-open.mjs` (sets the risk label and footer); the review and merge steps are in `docs/agents/workflow.md` → Merging into dev

The CI pipeline runs automatically on every PR:
- Biome lint and format check
- TypeScript type check
- Repository blast-radius guardrails
- Documentation local-link and heading checks
- Design-system generated-block drift and warning contrast checks
- TypeScript unit tests across all workspace packages
- Build (all apps)
- For FastAPI: lint, type check, tests

All checks must pass before merging.

---

## Code conventions

These are enforced by Biome and TypeScript — you'll get errors if you break them.

### TypeScript

| Rule | Detail |
|---|---|
| No `any` | Use `unknown` and narrow. Biome flags `any`. |
| No `forwardRef` | React 19: pass `ref` as a prop directly |
| Server Components by default | Only add `"use client"` when you need interactivity or browser hooks |
| No `process.env` directly | Use the typed `env` object from the app's `src/env.ts` |
| Path aliases | Use `@/` (maps to `src/`) not relative `../../` for cross-directory imports |

### Dependencies

| Rule | Detail |
|---|---|
| Shared deps use `catalog:` | Reference versions from `pnpm-workspace.yaml` catalog, never hardcode |
| UI from `@barrelsgd/ui` | Don't reimplement primitives; import from the shared library |
| API calls via `@barrelsgd/api-client` | Don't write raw fetch calls to FastAPI endpoints in web apps |

### Generated files

`packages/api-client/src/gen/` is committed. When FastAPI routes change:

1. Regenerate `apps/api/fastapi/openapi.json` (never hand-edit it or `src/gen/`)
2. Run `pnpm generate:api-client` from the repo root
3. Run `pnpm generate:api-routes` to refresh `docs/api/routes.md`, and update
   `docs/api/contracts.md` when the blast-radius check asks for it
4. Commit `openapi.json`, `src/gen/`, `docs/api/routes.md` and any contract
   documentation together

CI checks that these stay in sync. If the check fails, regenerate and commit.

---

## Adding a new web app

If you're ever scaffolding a new app:

1. Claim its port and host in [docs/ports.md](docs/ports.md) first
   (`scripts/ci/check-ports.mjs` enforces the table)
2. Copy an existing simple app (e.g. `gms`) as a starting point; folders under
   `apps/web/*` and `apps/pwa/*` join the workspace automatically through the
   globs in `pnpm-workspace.yaml`. For an installable phone app run
   `pnpm new:pwa` instead (it scaffolds `apps/pwa/<app>` on `packages/pwa-kit`)
3. Add a `turbo.json` task entry if needed
4. Add its dev script to the root `package.json`
5. Add it to the workspace layout in `README.md`
6. Add its env vars to `docs/env.md`
7. Create an `AGENTS.md` for the app's rules and, if useful, a short `README.md`
   following the [app README template](#app-readme-template)

### A whole product: API module and phone app

`node scripts/product/new-product.mjs <name> --port <port> --title "<Name>"` makes
both halves of a small product that organisations use:

- `apps/api/fastapi/src/<name>`: manifest, entitlement, permission keys, two routes,
  tests, and a migration that adds an empty schema;
- `apps/pwa/<name>`: sign-in at auth.barrels.gd, business picker, first screen, tests;
- their lines in every shared file, and the regenerated API contract, client and docs.

It needs uv, PostgreSQL and Redis as the API tests do, takes about a minute, and ends
with the list of what a person still has to do. Name it with one word that no module or
permission key uses: the command refuses the others.

Start on a branch with nothing uncommitted, or it stops.

`node scripts/product/remove-product.mjs <name>` takes the product out again. It works
until the product is in `dev`; after that a database may hold records, and removal is
the `REMOVED_PRODUCTS` work in `apps/api/fastapi/src/module_layers.py`.

A new list that has to name every product belongs in
`scripts/product/registrations.mjs`, in the same pull request.

### App README template

```markdown
# AppName (`@barrelsgd/web-appname`)

One-paragraph description of what this app does and who it's for. Port **XXXX**.

## Development

From repo root:

\```bash
pnpm install
cp apps/web/appname/.env.local.example apps/web/appname/.env.local
pnpm dev:web:appname
\```

The app runs on `http://localhost:XXXX`.

## Run from app directory

\```bash
cd apps/web/appname
pnpm dev
\```

## Environment Variables

See `.env.local.example` for required values:

- `VARIABLE_NAME` — description

## Quality Commands

\```bash
pnpm check
pnpm check:ci
pnpm type-check
\```
```

---

## Ownership and confidentiality

- All software contributed to this repository is owned by Barrels Grenada (see
  the [licence section](README.md#license) and the
  [IP boundary](docs/strategy/barrels-ip-boundary.md)). Contribute only after
  agreeing this with Barrels Grenada in writing.
- Commit only from your own accounts and equipment, never from client
  (GAA/GMS) accounts or devices.
- The repository is public. Never commit GAA/GMS confidential material:
  personal or staff data, unpublished internal documents, credentials, or
  infrastructure details beyond placeholders. Keep such material, plus
  employment, negotiation and legal drafts, in the gitignored `/private/`
  folder.
- Client-owned documents carry `Owner: GAA` or `Owner: GMS` in their header.

## Getting help

- **Architecture and how things connect:** [docs/technical-overview.md](docs/technical-overview.md)
- **Environment variables:** [docs/env.md](docs/env.md)
- **Something broken:** [docs/troubleshooting.md](docs/troubleshooting.md)
- **Design system:** [docs/design-system.md](docs/design-system.md)
