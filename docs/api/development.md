# API Development Guide

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-11

> Scope: FastAPI backend in `apps/api/fastapi`

This guide reflects the current monorepo scripts and Docker Compose layout.

## Run Modes

### Mode A: Repo root workflow (recommended)

Use this for daily development when you want shared infra and API together.

```bash
# from repo root
pnpm install
cp infra/docker/.env.local.example infra/docker/.env.local
cp apps/api/fastapi/.env.local.example apps/api/fastapi/.env.local
pnpm start
```

Useful root commands:

- `pnpm start` - start shared infra + FastAPI
- `pnpm stop` - stop FastAPI and shared infra
- `pnpm status` - show container status
- `pnpm reset` - reset shared infra volume and start Postgres only

The local database is PostgreSQL 18 (`postgis/postgis:18-3.7`). A volume from the
earlier PostgreSQL 17 image does not start on it: dump it first if you need the data,
then `pnpm reset` ([PostgreSQL 18 upgrade](../operations/postgres-18-upgrade.md#local-development)).

### Mode B: API directory workflow

Use this when iterating only on FastAPI.

```bash
# from repo root (one time per session)
docker compose -p grenmet --env-file infra/docker/.env.local \
  -f infra/docker/docker-compose.yml --profile tools up -d

# then
cd apps/api/fastapi
cp .env.local.example .env.local
docker compose -p grenmet-api --env-file .env.local \
  -f docker-compose.yml watch
```

Important: `apps/api/fastapi/docker-compose.yml` expects an external Docker network named `grenmet`, created by the shared infra compose file.

## Service Endpoints

Interactive docs are served only when `ENVIRONMENT` is `local` or `staging`
(`SHOW_DOCS_ENVIRONMENTS` in `src/main.py`); production hides them.

- Swagger: `http://localhost:8000/swagger`
- ReDoc: `http://localhost:8000/redoc`
- Scalar docs: `http://localhost:8000/scalar`
- OpenAPI JSON: `http://localhost:8000/api/v1/openapi.json`
- Health: `http://localhost:8000/api/v1/utils/health-check/`
- Adminer: `http://localhost:8080`
- MailCatcher: `http://localhost:1080`

## FastAPI Compose Behavior

The API compose file currently defines:

- `prestart`
- `api`
- `redis`
- `worker`
- `nhc-worker` (the NHC collection worker, `src/nhc/AGENTS.md`)

It does not define `db`, `adminer`, or `mailcatcher`; those come from `infra/docker/docker-compose.yml`.

Live-reload details:

- Source, alembic, scripts, tests, and templates are bind-mounted into the API container.
- `develop.watch` rebuilds when the root lock/workspace or FastAPI `pyproject.toml` changes.

## Production parity

Local development runs the backend the way production runs it (#2968). Check a
change that way before pushing:

```bash
scripts/ops/api-prod-like.sh up      # build, start, wait for /api/v1/utils/ready/
scripts/ops/api-prod-like.sh config  # print the merged compose without starting anything
scripts/ops/api-prod-like.sh down    # stop the API services; `pnpm start` returns to live reload
```

The script layers `apps/api/fastapi/docker-compose.prod-like.yml` over the normal
API compose: no source bind mounts on `prestart`, `api`, `worker` or `nhc-worker`
(`docker inspect` shows none), the `api` command is the Dockerfile `CMD` (no
`--reload`), `prestart` does not `uv sync` at boot, and there are no `develop.watch`
rebuild rules. Host only, like `pnpm start`.

**Deliberately different locally**

- Live reload and source bind mounts (`pnpm start`); `PRESTART_SYNC=1` follows from them.
- `ENVIRONMENT=local` and the local env template (`apps/api/fastapi/.env.local.example`).
- The local template leaves `WXWATCH_FEED_IGNORED_SOURCES` commented out. Deployed API and worker containers receive an empty list unless one is supplied.
- No Traefik, TLS or socket proxy; ports published on `localhost`.
- Mailpit/MailCatcher instead of real mail, and no Resend, Stripe, storage, Sentry or SSO secrets.
- Web apps run on `next dev`, not the built images.
- The API image is built from `apps/api/fastapi/Dockerfile`; production builds `Dockerfile.prod`
  (multi-stage, proxy headers, graceful-shutdown flags) and runs `arq` directly.
- Local images are built on your machine and tagged `grenmet-api:local`; the Postgres and
  Redis images are named in `infra/docker/docker-compose.yml` and the API compose, the deploy
  ones come from the `CORE_POSTGRES_IMAGE` and `CORE_REDIS_IMAGE` repository variables.
- No `mem_reservation`, restart policy, log bounds, `stop_grace_period` or `oom_score_adj`.

**Kept identical**

- The service set: `prestart` (migrations), `api`, `worker`, `nhc-worker`, `redis`, and Postgres as `db` (`postgres` locally).
- Postgres: the PostGIS 18 image, digest-pinned.
- Redis: a digest-pinned Redis 7 image with `--appendonly yes --appendfsync everysec --save 60 1 --maxmemory 96mb --maxmemory-policy noeviction`.
- `mem_limit` of `db` 768m, `prestart` 768m, `api` 1g, `redis` 128m, `worker` 768m, `nhc-worker` 640m.
- The migration step (`scripts/prestart.sh`) and the worker commands (`arq`).

CI enforces the identical list: `scripts/guardrails/dev-parity.test.mjs` compares
`infra/docker/docker-compose.deploy.yml` with the two local compose files and
fails on any difference outside its allowlist. A deliberate new difference goes in
that allowlist and in the list above, in the same PR.

## Development Commands (inside `apps/api/fastapi`)

```bash
# Logs
docker compose -p grenmet-api --env-file .env.local -f docker-compose.yml logs -f api

# Shell
docker compose -p grenmet-api --env-file .env.local -f docker-compose.yml exec api bash

# Migrations
docker compose -p grenmet-api --env-file .env.local -f docker-compose.yml exec api uv run --frozen --package fast-back alembic upgrade head
docker compose -p grenmet-api --env-file .env.local -f docker-compose.yml exec api uv run --frozen --package fast-back alembic revision --autogenerate -m "message"

# Tests
docker compose -p grenmet-api --env-file .env.local -f docker-compose.yml exec api uv run --frozen --package fast-back pytest tests/<domain>
```

## Helper Scripts

```bash
./scripts/dev.sh start
./scripts/dev.sh logs-api
./scripts/dev.sh migrate
./scripts/dev.sh test-cov <domain>
./scripts/format.sh
./scripts/lint.sh
```

Notes:

- `./scripts/dev.sh logs-db` and `./scripts/dev.sh db-shell` expect a `db` service in the same compose file, so they are not reliable with the current API compose layout.
- Use the shared infra compose to inspect Postgres:

```bash
docker compose -p grenmet --env-file ../../../infra/docker/.env.local \
  -f ../../../infra/docker/docker-compose.yml --profile tools logs -f postgres
```

## Databases and migrations

The main application database uses `alembic.ini`. Five domains own separate
databases with their own Alembic histories, and `scripts/prestart.sh` upgrades
each one on start:

| Domain | Config |
| --- | --- |
| wxproducts | `src/wxproducts/alembic.ini` |
| wxwatch | `src/wxwatch/alembic.ini` |
| eregister | `src/eregister/alembic.ini` |
| janitorial | `src/janitorial/alembic.ini` |
| transport | `src/transport/alembic.ini` |

These histories are **hand-written SQL, not autogenerated**. Their `env.py`
sets `target_metadata` to `None` or an empty `MetaData`, checks the database
name before running, and takes an advisory lock. To add one:

1. Copy the latest file in `src/<domain>/migrations/versions/` to the next
   number, e.g. `0003_<slug>.py`.
2. Set `revision = "<domain>_0003"` and `down_revision = "<domain>_0002"`.
3. Write `upgrade()` and a working `downgrade()` with `op.execute(...)`, naming
   indexes and constraints explicitly.
4. Apply it: `uv run --frozen --package fast-back alembic -c src/<domain>/alembic.ini upgrade head`.

The sequential `NNNN_slug.py` names and namespaced revision IDs are deliberate:
they keep each domain's history ordered and independent. Never point a
main-database migration at these tables, and never add new Drizzle migrations
in gaa-admin. Schema changes are Ask First.

## Expand, then contract

The previous release keeps running while a deploy rolls, so a migration must
be additive to ship:

- **Expand** (merges freely): a new table, a new nullable column or one with a
  server default, an index built `CONCURRENTLY`, or a constraint added
  `NOT VALID` and validated in a later step.
- **Contract** (its own later migration): a drop of a table, column, constraint,
  index, view, trigger, function, sequence or type; a rename (not that of a
  constraint, see below); a type change; a `TRUNCATE`; `NOT NULL` on an existing
  column. Raw SQL that does any of these is read the same way.

A contract migration carries a module-level marker:

```python
CONTRACT = {"expand_revision": "abc123", "contract_after": "2026-12-01"}
```

- `expand_revision` must be an **ancestor** of this migration in its
  `down_revision` chain, not just any revision in the directory.
- The expand's filename date plus 7 days must be on or before `contract_after`.
  The filename date stands in for the merge date. Numbered domain files have no
  date, so only the marker's form and chain are checked there. Every file in
  `alembic/versions/` must carry a `YYYY-MM-DD_` prefix.
- This migration's filename date must be on or after `contract_after`.

`tests/test_migration_safety.py` fails a destructive operation with no marker, a
marker naming a revision off the chain, and a date that is too early for either
side. A `# migration-safety:` waiver never covers a destructive operation.

**Another name for a constraint** touches no data, so it needs no contract step but a
waiver, like a lock: `ALTER TABLE … RENAME CONSTRAINT … TO …`, alone in its statement,
with a reason that says that no code of the running release uses either name. Anything
beside it in the same statement is read as destructive again.

**Limit: a marker allows destructive operations on any table in the file.** The
check cannot tell whether a `drop_column` belongs to the expanded table. The
reviewer checks each destructive operation in a marked file against the expand
migration.

A call the check cannot read (unreadable SQL, or a module-level helper such as
`_backfill()`) fails unless the file has the marker or the call carries
`# migration-safety: no destructive ops` on its own line after review.
A waiver comment binds to its own line or lines inside the call, never to the
line above. Helpers are not expanded,
so the reviewer must read them.

`tests/migration_safety_baseline.json` has two lists. `frozen` is every migration
on origin/dev when the rule landed, and its sorted hash is pinned in the test.
`grandfathered` lists the frozen files that break the rule. A new migration is
checked, never grandfathered, and changing `frozen` fails the test.
`grandfathered` shrinks only: a test fails for any listed file that passes.

The staging readiness recap flags every contract migration `⚠ deletes or renames
data` (`docs/agents/workflow.md`).

## A fast, disposable test database

`scripts/agents/test-db.sh up` starts a second Postgres for tests only
(`grenmet-postgres-test`, 127.0.0.1:5433): the development image and first-boot
scripts, data in RAM, `fsync`, `synchronous_commit` and `full_page_writes` off,
300 connections. `down` removes it; `status` says whether it is ready. It never
touches the development database on 5432, and a crash loses everything in it by
design, so nothing but tests may use it. It is for the host: the port is bound
to the host's loopback, so from the agent devcontainer the probe finds nothing
and tests keep using `host.docker.internal:5432`. Keep 5433 free for it;
`api-env.sh` uses whatever listens there and prints a line saying so.

While it is running, `scripts/agents/api-env.sh` (and so `pnpm verify:changed`)
uses it automatically, on `127.0.0.1`, when `POSTGRES_SERVER` and `POSTGRES_PORT`
are not set. Set either, or `TEST_DB_AUTO=0`, to use another database.

It made the full suite about 20% faster than an on-disk Postgres when measured, and
a single test file about twice as fast, because database setup dominates there.
The worker count matters more than the database.

## Running tests from the agent devcontainer

The devcontainer has no docker CLI, and Compose hostnames don't resolve there.
With the host stack running, override the hosts (full list in
`apps/api/fastapi/AGENTS.md` → Testing):

```bash
cd apps/api/fastapi
uv sync --frozen --package fast-back
POSTGRES_SERVER=host.docker.internal REDIS_URL=redis://host.docker.internal:6379/0 \
  uv run --frozen --package fast-back pytest tests/<domain> -n 2 --dist load
```

## Writing code

Conventions (structure, two-layer models, dependencies, errors, async rules,
OpenAPI contract) are in `apps/api/fastapi/AGENTS.md`, which follows
[fastapi-best-practices](https://github.com/zhanymkanov/fastapi-best-practices).
Each domain has `src/<domain>/AGENTS.md`. The end-to-end recipe is
[`docs/playbooks/full-stack-feature.md`](../playbooks/full-stack-feature.md).

## Database Seeding

```bash
docker compose -p grenmet-api --env-file .env.local -f docker-compose.yml exec api python scripts/seed_data.py --reset
```

Related scripts:

- `scripts/seed_data.py`
- `scripts/clear_seed_data.py`
- `scripts/README.md` (seeding options and the other scripts)

## OpenAPI Export

Regenerate `openapi.json` from the app object:

```bash
cd apps/api/fastapi
PROJECT_NAME='Barrels Grenada' uv run --frozen --package fast-back python -c "from src.main import app; import json; json.dump(app.openapi(), open('openapi.json', 'w'), indent=2)"
```

This is useful before regenerating `packages/api-client`.

## Troubleshooting

### `network grenmet not found`

Start shared infra first:

```bash
docker compose -p grenmet --env-file infra/docker/.env.local \
  -f infra/docker/docker-compose.yml --profile tools up -d
```

### Docs not found at `/docs`

The app uses `/swagger` and `/redoc` (not `/docs`).

### Port 8000 already in use

Stop conflicting service or change the API host port in `apps/api/fastapi/docker-compose.yml`.

### Fresh restart

```bash
cd apps/api/fastapi
docker compose -p grenmet-api --env-file .env.local -f docker-compose.yml down --remove-orphans
docker compose -p grenmet-api --env-file .env.local -f docker-compose.yml build --no-cache
docker compose -p grenmet-api --env-file .env.local -f docker-compose.yml watch
```
