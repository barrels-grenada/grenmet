# Troubleshooting

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-11

Common development issues and how to fix them.

---

## Table of Contents

- [Docker / infrastructure](#docker--infrastructure)
- [Auth and sessions](#auth-and-sessions)
- [TypeScript and types](#typescript-and-types)
- [Turbo cache](#turbo-cache)
- [Database](#database)
- [Port conflicts](#port-conflicts)
- [pnpm / dependencies](#pnpm--dependencies)
- [Cloud sessions](#cloud-sessions)

---

## Docker / infrastructure

### Postgres won't start or keeps restarting

```bash
pnpm status    # check which containers are unhealthy
pnpm reset     # wipe volumes and restart fresh (destroys all local data)
```

`pnpm reset` already removes the local infrastructure volumes. Do not run it
unless the data loss is intentional.

### FastAPI container exits immediately

1. Check `.env.local` in `apps/api/fastapi/` exists and has `POSTGRES_*` values filled in.
2. Run `pnpm status`, then inspect the API service from the repository root:
   `docker compose -p grenmet-api --env-file apps/api/fastapi/.env.local -f apps/api/fastapi/docker-compose.yml logs api`.
3. Common cause: Postgres isn't ready yet — wait 5–10 seconds and try `pnpm start` again.

### Can't reach `http://localhost:8000`

- FastAPI runs in Docker. Make sure `pnpm start` is running (not just the web app).
- Check `pnpm status` to confirm the `fastapi` container is healthy.
- Check firewall or VPN isn't blocking port 8000.

---

## Auth and sessions

### Infinite redirect loop on sign-in

Symptom: browser bounces between the app and `web-auth` indefinitely.

Causes and fixes:

1. **Single sign-on not configured** — the app's `*_SSO_CLIENT_SECRET` must be set to the same value for the API and the web app (ADR-0017); a 503 from `/auth/callback` means it is missing.
2. **`AUTH_APP_URL` wrong** — must point to where `web-auth` is running, e.g. `http://localhost:3000`.
3. **`AUTH_ALLOWED_RETURN_HOSTS` missing or wrong** — in `web-auth`'s `.env.local`, this must include the host of the app you're redirecting back to, e.g. `localhost:3002`.
4. **Session cookie not set** — open browser DevTools → Application → Cookies and check the app's own cookie (for example `admin_session` on gaa-admin, `cms_session`, `events_session`, `auth_session` on auth; every name is in [env.md](./env.md)) is present after sign-in.

### `exchangeSessionForAccessToken` throws 401

The session token is invalid or expired. Fix:
1. Clear the cookie in DevTools and sign in again.
2. Check FastAPI is running and the session wasn't deleted from the DB.

### Sign-out doesn't redirect

The `signOut()` client call posts to `/auth/logout` on the current app. Make sure the Route Handler exists at `src/app/auth/logout/route.ts` in the app (it uses the helper in `packages/auth/src/server/account-routes.ts`). Check the network tab for a 404.

---

## TypeScript and types

### `Type '...' is not assignable to type '...'` after pulling

Often caused by a stale API client. If FastAPI routes changed and `packages/api-client/src/gen/` was updated, rebuild:

```bash
pnpm build
```

Or regenerate the client if `openapi.json` also changed:

```bash
pnpm generate:api-client
pnpm build
```

### `Cannot find module '@barrelsgd/ui/...'` or `'@barrelsgd/auth/...'`

The shared package needs to be built first:

```bash
pnpm build
```

For a faster rebuild of just the affected packages:

```bash
turbo run build --filter=@barrelsgd/ui
turbo run build --filter=@barrelsgd/auth
```

### Type errors only on CI, not locally

1. CI runs on Linux — file casing matters. Check that import paths match the actual filename casing exactly.
2. Biome formatting rules can differ between macOS and Linux. Run `pnpm fix` before pushing.

---

## Turbo cache

### Build output looks stale after code changes

Turbo aggressively caches. Force a clean run:

```bash
turbo run build --force   # ignore cache for this run
pnpm clean                # removes the root node_modules only (git clean -xdf node_modules)
```

### `pnpm type-check` passes locally but CI fails

Turbo hashes only the variables in the root `turbo.json` `globalEnv` (`NODE_ENV`, `NEXT_PUBLIC_*`, `SENTRY_PROJECT`) and in a package's own `turbo.json` task `env` (for example `apps/web/auth/turbo.json`), so a new variable listed in neither does not invalidate the cache. If a new variable in an app's `env.ts` changes its build, add it to that app's `turbo.json` `build.env`; see [env.md](./env.md#turbo-cache-and-env-vars).

---

## Database

### FastAPI domain migration fails

`wxwatch`, `wxproducts`, `eregister`, `janitorial`, and `transport` are owned by
FastAPI via dedicated Alembic histories. The web portal consumes them through
the generated API client. gaa-admin has no ORM or database access (Drizzle was
removed on 2026-09-23); the adopted Drizzle history lives in FastAPI as
`src/<domain>/migrations/drizzle-history.json`.

1. Make sure `POSTGRES_SERVER`/`DATABASE_URL` points to the correct database
   (wxwatch and wxproducts use different DBs — check
   `apps/api/fastapi/docker-compose.yml` for the database names).
2. Run the relevant migrations from `apps/api/fastapi`:

```bash
cd apps/api/fastapi
uv run --frozen --package fast-back alembic -c src/wxwatch/alembic.ini upgrade head
uv run --frozen --package fast-back alembic -c src/wxproducts/alembic.ini upgrade head
uv run --frozen --package fast-back alembic -c src/eregister/alembic.ini upgrade head
uv run --frozen --package fast-back alembic -c src/janitorial/alembic.ini upgrade head
uv run --frozen --package fast-back alembic -c src/transport/alembic.ini upgrade head
```

3. If a migration conflicts with an existing schema, inspect
   `apps/api/fastapi/src/wxwatch/migrations/versions/` (or
   `src/wxproducts/migrations/versions/`) — do not delete migration files; fix
   forward.

### Schema change isn't reflected after editing a schema file

You must generate a new Alembic revision after every schema change. Skipping
this step means the migration file is not created and the change will not
apply.

```bash
cd apps/api/fastapi
uv run --frozen --package fast-back alembic -c src/wxwatch/alembic.ini revision -m "message"
uv run --frozen --package fast-back alembic -c src/wxwatch/alembic.ini upgrade head
```

Commit both the schema file and the generated migration.

### Adminer shows empty tables after `pnpm reset`

`pnpm reset` wipes volumes. You need to re-run seed scripts if you need test data:

- FastAPI core domains: `cd apps/api/fastapi && uv run --frozen --package fast-back python -m scripts.seed_data`
- wxwatch / wxproducts / eRegister: data comes from the normal ingestion or
  observation-entry flow after migrating
- janitorial / transport: FastAPI prestart runs the create-once catalogue seeder
  from `scripts/seed_catalogues.py`; it preserves existing rows

---

## Port conflicts

### Port already in use

Find and kill the conflicting process:

```bash
# macOS/Linux
lsof -i :3001 | grep LISTEN

# Windows
netstat -ano | findstr :3001
taskkill /PID <pid> /F
```

App ports are listed in [`docs/ports.md`](./ports.md) (canonical) and the [Technical Overview — web apps at a glance](./technical-overview.md#the-web-apps-at-a-glance). Infrastructure ports: FastAPI `:8000`, Adminer `:8080`, MailCatcher `:1080`.

---

## pnpm / dependencies

### `ERR_PNPM_WORKSPACE_PKG_NOT_FOUND` or missing workspace package

```bash
pnpm install
```

If that doesn't resolve it, the package may not be in `pnpm-workspace.yaml`. Check that the app or package path is listed there.

### `catalog:` version not resolving

If you added a new dep with `"package-name": "catalog:"` but didn't add the version to `pnpm-workspace.yaml` under `catalog:`, you'll get a resolution error. Add the version to the catalog, then run `pnpm install`.

### `node_modules` corruption after switching branches

```bash
pnpm clean    # removes the root node_modules only (git clean -xdf node_modules)
pnpm install
```

`pnpm clean` only touches `node_modules` paths; your untracked source files stay.

### `pnpm install` rewrites `pnpm-lock.yaml` on WSL (adds `@pnpm/exe`)

After `pnpm install`, `pnpm verify:changed` or a push, `git status` shows a
modified `pnpm-lock.yaml` with about 19 added lines for `@pnpm/exe`, and the
Stop hook asks to commit it. `pnpm install --frozen-lockfile` still passes, so
the committed lockfile is valid.

**Cause:** inside WSL, `pnpm` can resolve to the Windows install
(`/mnt/c/Users/<you>/AppData/Local/pnpm/pnpm`). The Windows distribution is the
standalone `@pnpm/exe` build, which records itself in
`packageManagerDependencies`. Setting `manage-package-manager-versions=false`
does not stop it.

```bash
command -v pnpm   # a path under /mnt/c is the cause
```

**Fix:** use a native pnpm from the `packageManager` field. Run
`corepack enable pnpm` in WSL and make sure that shim comes before any
`/mnt/c/...` entry on `PATH`, or set `appendWindowsPath = false` under
`[interop]` in `/etc/wsl.conf` and restart WSL (`wsl --shutdown`). Check both
parts, because `pnpm install --frozen-lockfile` exits 0 with either binary:

```bash
command -v pnpm                                                    # must not be under /mnt/c
pnpm install --frozen-lockfile && git diff --stat -- pnpm-lock.yaml   # must print nothing
```

Never commit that rewrite. Read `git diff pnpm-lock.yaml`
first: if the only change is the `@pnpm/exe` importer entry and its package and
snapshot blocks, `git checkout pnpm-lock.yaml` removes it. If you changed
dependencies on purpose, or another agent's lockfile change is in the tree,
delete just the `@pnpm/exe` blocks and keep the rest (issue #432, closed).

### `Required uv version ... does not match the running version`

The root `pyproject.toml` sets `required-version = ">=0.13.8,<0.14"` so your
machine, CI and the Docker images use one uv line (the lockfile format follows
the uv version). A plain `uv self update` installs the newest release, which
may be outside the range. Install the pinned one:

```bash
uv self update 0.13.8
```

---

## Cloud sessions

Run `scripts/agents/cloud-bootstrap.sh` first (it is a `SessionStart` hook; see [tool usage](agents/tool-usage.md#cloud-sessions)). Signatures it fixes:

### `error: No interpreter found for Python 3.14.7`

The container's uv predates the pinned Python. The bootstrap upgrades uv and installs it.

### `ERR_PNPM_UNSUPPORTED_ENGINE` or `Exec format error` from turbo

Node is below `engines.node`, or pnpm re-exec'd into a placeholder tool shim. The bootstrap provides Node 24 and the pinned `@pnpm/exe`, and sets `npm_config_manage_package_manager_versions=false`.

### `ModuleNotFoundError: No module named 'gms_ingest'`

`uv sync` ran without `--package gms-ingest`. Sync both packages.

### `pnpm-lock.yaml` modified by a gate, or a stray `dump.rdb`

Both are side effects of tools run outside the bootstrap. Restore the lockfile with `git checkout -- pnpm-lock.yaml`; `dump.rdb` is now ignored, but start Redis with `--dir /tmp --save ""`.

---

If your issue isn't covered here, check the [Technical Overview](./technical-overview.md) for how the system fits together, or inspect the relevant app's `AGENTS.md` for app-specific context.
