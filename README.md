# Barrels Grenada Monorepo

The primary software repository for Barrels Grenada products and closely
related client delivery. GAA is a client organisation; GMS is its
meteorological department, not a Barrels product. See the
[Portfolio Planning System](docs/portfolio/) for ownership, priorities, and
repository coverage.

Start with the [Technical Overview](docs/technical-overview.md) for the app
inventory, backend boundaries, and a source-linked HR dashboard walkthrough.

## Workspace Layout

```text
barrelsgd/
├── apps/                       # Application code
│   ├── api/
│   │   └── fastapi/            # FastAPI modular monolith (domains listed in src/domains.py)
│   ├── web/
│   │   ├── account/            # Barrels account: profile, security, sessions, apps (account.barrels.gd)
│   │   ├── admin/              # Barrels control plane (superuser console)
│   │   ├── auth/               # Shared sign-in/sign-up hub for every app
│   │   ├── babydoll/           # Babydoll Beauty Bar client website (static, Cloudflare Pages)
│   │   ├── barrels/            # Static Barrels Grenada hub for barrels.gd (Cloudflare Pages)
│   │   ├── bookings/           # Barrels Bookings: public booking flow and staff studio
│   │   ├── cap/                # GMS public CAP alert hub and CAP desk
│   │   ├── cms/                # GMS editorial content service (Payload CMS)
│   │   ├── commit/             # Commit, the Barrels engineering blog (static)
│   │   ├── docs/               # Public Barrels documentation (static MDX)
│   │   ├── elections/          # Elections Grenada coverage and civic education (static)
│   │   ├── events/             # Barrels Events: discovery, community and organiser console
│   │   ├── gaa/                # GAA corporate website (static)
│   │   ├── gaa-admin/          # GMS/GAA staff portal
│   │   ├── games/              # Barrels Games: small browser games (static)
│   │   ├── gms/                # Public GMS weather website (design system reference app)
│   │   ├── gmsdash/            # GMS Pro client service
│   │   ├── hr/                 # Barrels HR (multi-organisation; scaffold)
│   │   ├── learn/              # Barrels Learn: free short courses (static)
│   │   ├── mbia/               # Maurice Bishop International Airport public site
│   │   ├── ops/                # Operations Center: one organisation's operations picture
│   │   └── signal/             # Grenada Signal news and entertainment (MDX)
│   └── pwa/                    # Installable phone apps on packages/pwa-kit
│       ├── bus/                # Staff bus, for drivers and riders
│       ├── janitor/            # Janitor
│       ├── carpark/            # Barrels Parking
│       ├── printix/            # Ticket scanner (becoming the Barrels Events Scanner)
│       ├── salesbus/           # Salesbus point of sale
│       └── shopkeeper/         # Shop Keeper
├── packages/
│   ├── admin-kit/              # Shared admin dashboard shell and page blocks (ADR-0068)
│   ├── api-client/             # TypeScript API client (Kubb-generated from OpenAPI)
│   ├── auth/                   # Shared auth/session package (@barrelsgd/auth)
│   ├── bookings-web/           # Public booking flow used by the bookings app
│   ├── cms-migrations/         # Runtime dependencies for CMS migrations
│   ├── email-templates/        # Shared React Email templates
│   ├── gms/                    # GMS-owned assets, product definitions and components
│   ├── mutation-testing/       # StrykerJS tooling for the weekly mutation run
│   ├── pwa-kit/                # Shared phone-app kit for apps/pwa
│   ├── theme/                  # Shared theme and preference utilities
│   ├── tsconfig/               # Shared TypeScript config
│   └── ui/                     # Brand-neutral shared UI component library
├── docs/                       # Engineering documentation (start with technical-overview.md)
├── infra/
│   ├── docker/                 # Compose files for local, staging and production stacks
│   ├── postgres/               # Database init and grant scripts
│   ├── weather/                # SURFACE, wis2box and collector host deployment
│   ├── workers/                # Cloudflare Workers that are not apps
│   ├── cloudflare/             # Cloudflare IP ranges
│   └── github/                 # Repository ruleset snapshot
├── scripts/                    # Tooling, CI, guardrails and Python collectors
│   ├── gms-ingest/             # GMS source-data ingest (NHC archive)
│   ├── gnc-collector/          # GeoNetCast receiver → WxWatch satellite images
│   ├── scrapy-wxwatch/         # Weather images downloader (Scrapy, Python/uv)
│   └── sutron-collector/       # Sutron weather-station edge collector
├── tests/                      # Cross-app Playwright kit and staging journeys
├── geonetcast/                 # GNC-A satellite and NWP training resources (vendored)
├── notebooks/                  # Data / exploration
├── surface/                    # GMS SURFACE CDMS stack (vendored)
├── wis2box/                    # GMS WIS2 deployment stack (vendored)
├── pyproject.toml              # Root uv workspace definition
├── uv.lock                     # Shared Python dependency lock
└── README.md                   # This file
```

**notebooks/** contains data exploration assets (for example cartopy and ECMWF experiments). See [notebooks/README.md](notebooks/README.md).

## Quick Start

### Recommended (from repo root)

Run `pnpm start` and web dev servers on the **host**. Use the
[agent devcontainer](.devcontainer/README.md) for editing, formatting, types,
and tests; it does not have Docker access.

```bash
# Install JS dependencies
pnpm install

# Create the two env files required by pnpm start (first time)
cp infra/docker/.env.local.example infra/docker/.env.local
cp apps/api/fastapi/.env.local.example apps/api/fastapi/.env.local

# Start shared infra + FastAPI
pnpm start

# Optional: run all workspace dev tasks
pnpm dev
```

- **API Swagger**: <http://localhost:8000/swagger>
- **API ReDoc**: <http://localhost:8000/redoc>
- **API Scalar**: <http://localhost:8000/scalar>
- **OpenAPI JSON**: <http://localhost:8000/api/v1/openapi.json>
- **Health Check**: <http://localhost:8000/api/v1/utils/health-check/>
- **Adminer**: <http://localhost:8080>
- **Mail (Mailpit, the `mailcatcher` service)**: <http://localhost:1080>

For all available scripts, see [Scripts](#scripts) below.

### API-only workflow (from app directory)

If you want to run FastAPI directly from its app directory, ensure shared infra is already up:

```bash
# from repo root
docker compose -p grenmet --env-file infra/docker/.env.local \
  -f infra/docker/docker-compose.yml --profile tools up -d

# then
cd apps/api/fastapi
cp .env.local.example .env.local
docker compose -p grenmet-api --env-file .env.local \
  -f docker-compose.yml watch
```

See [docs/api/development.md](docs/api/development.md) for details.

### Web apps

From repo root, `pnpm dev:web:<app>` starts one web app and
`pnpm dev:pwa:<app>` one phone app: `account`, `admin`, `auth`, `babydoll`,
`bookings`, `cap`, `cms`, `commit`, `docs`, `elections`, `events`, `gaa-admin`,
`gms`, `gmsdash`, `mbia`, `signal`; phone apps `janitor`, `printix`,
`salesbus`, `shopkeeper`. Each app's rules and commands are in its
`AGENTS.md` (for example [apps/web/gms/AGENTS.md](apps/web/gms/AGENTS.md)).
`games`, `hr`, `learn` and `ops` have no root script yet; run
`pnpm --filter @barrelsgd/web-<app> dev`.

The [Barrels hub](apps/web/barrels/README.md) is a separate static site:
`node apps/web/barrels/build.mjs`. It has no dev server and no root dev script.
Ports are listed in [docs/ports.md](docs/ports.md).

### Python workspace

Python projects use one root uv workspace, lockfile, Python version, and virtual
environment. Each member keeps its dependencies in its own `pyproject.toml`;
select a member with `--package`, similar to pnpm's `--filter`:

```bash
uv sync --frozen --package fast-back
uv run --frozen --package fast-back pytest

uv sync --frozen --package wxwatch
uv run --frozen --package wxwatch python scripts/scrapy-wxwatch/run_crawlers.py goes19

uv sync --frozen --package sutron-collector
uv run --frozen --package sutron-collector pytest scripts/sutron-collector/tests

uv run --isolated --frozen --package gnc-collector python -m pytest scripts/gnc-collector/tests

uv sync --frozen --package notebooks
uv run --frozen --package notebooks jupyter lab
```

Do not run a bare `uv sync` at the root. The root project is virtual, and
`geonetcast` must only be synced inside the devcontainer because it builds
against native GDAL and HDF4 libraries.

## Scripts

All commands are run from the monorepo root.

### Run / infrastructure

| Script        | Description                                                       |
| ------------- | ----------------------------------------------------------------- |
| `pnpm start`  | Start shared infra (Postgres, Adminer, Mailpit) + FastAPI stack (API, Redis, worker) |
| `pnpm stop`   | Stop FastAPI stack and shared infra                               |
| `pnpm status` | Show status of infra and FastAPI containers                       |
| `pnpm reset`  | Wipe infra volumes and start Postgres only (fresh DB)             |

### Development – run one or all apps

| Script | App / scope |
| --- | --- |
| `pnpm dev` | All apps (Turbo dev in parallel) |
| `pnpm dev:web:<app>` | One web app (list under [Web apps](#web-apps)) |
| `pnpm dev:pwa:<app>` | One phone app under `apps/pwa` |

API (FastAPI): use `pnpm start` for infra + API, or follow the fully qualified
Compose commands in [docs/api/development.md](docs/api/development.md) for an
API-only workflow.

### Build and quality

| Script                                  | Description                                                        |
| --------------------------------------- | ------------------------------------------------------------------ |
| `pnpm build`                            | Build all (Turbo)                                                  |
| `pnpm lint`                             | Lint all                                                           |
| `pnpm check` / `check:fix` / `check:ci` | Check / fix / CI                                                   |
| `pnpm type-check`                       | Type-check all                                                     |
| `pnpm fix:changed`                      | Format changed files with Ultracite (normal task workflow)          |
| `pnpm fix`                              | Repo-wide Ultracite fix (deliberate broad changes only)              |
| `pnpm generate:api-client`              | Generate API client (uses current `apps/api/fastapi/openapi.json`) |
| `pnpm check:drift`                      | Verify generated API client is not older than `openapi.json`       |
| `pnpm clean`                            | Remove node_modules (git clean)                                    |

Tests: `pnpm test` runs every package; run one with `turbo run test --filter=<package>` (API: see [docs/api/testing.md](docs/api/testing.md); web: [docs/web/testing.md](docs/web/testing.md) and each app's `AGENTS.md`).

### Scripts / tools (not in package.json)

- **scrapy-wxwatch** – [scripts/scrapy-wxwatch](scripts/scrapy-wxwatch): Weather images downloader (Scrapy). From repo root: `uv sync --frozen --package wxwatch && uv run --frozen --package wxwatch python scripts/scrapy-wxwatch/run_crawlers.py goes19`. Replace `goes19` with another source, or pass `all` explicitly for a manual full run. Requires Python 3.14+; see [scripts/scrapy-wxwatch/pyproject.toml](scripts/scrapy-wxwatch/pyproject.toml). Optional: [scripts/scrapy-wxwatch/README.md](scripts/scrapy-wxwatch/README.md).
- **sutron-collector** – [scripts/sutron-collector](scripts/sutron-collector): Edge collector for the Sutron automatic weather station at Maurice Bishop International Airport. Exercise fixture mode before connecting to station hardware; see [scripts/sutron-collector/README.md](scripts/sutron-collector/README.md).
- **gnc-collector** – [scripts/gnc-collector](scripts/gnc-collector): Turns GOES-19 files from the Met office's GeoNetCast Americas receiver into Eastern Caribbean infrared and water-vapour images in the WxWatch archive. Try `--dry-run` with a public NOAA file first; see [scripts/gnc-collector/README.md](scripts/gnc-collector/README.md) and the [receiver runbook](docs/operations/geonetcast-receiver.md).

## Documentation

### Reference guides

| Document | Description |
| --- | --- |
| [Technical Overview](docs/technical-overview.md) | How the codebase fits together — monorepo structure, auth flow, shared packages, databases |
| [Portfolio Planning System](docs/portfolio/) | Company portfolio, GAA/GMS client programmes, and complete repository delivery map |
| [Contributing](CONTRIBUTING.md) | Branching strategy, commit conventions, pre-commit checklist, PR process, code conventions |
| [Deployment guide](docs/deployment.md) | Full step-by-step: GitHub setup, server provisioning, DNS, runners, secrets, staging and production |
| [Infrastructure & Operations](docs/infrastructure.md) | Runtime topology, health checks, incident triage, backups, restore, access review |
| [Security Baseline](docs/security.md) | Implemented controls, security rules, authz model, and known gaps |
| [API Contracts](docs/api/contracts.md) | API conventions, generated client policy, errors, pagination, health, public CAP feeds |
| [Data Architecture](docs/data-architecture.md) | Database ownership, migrations, backups, and data-governance rules |
| [Environment variables](docs/env.md) | All env vars for every app — what they do, which file, which service |
| [Troubleshooting](docs/troubleshooting.md) | Common dev issues — auth loops, stale types, Turbo cache, port conflicts, DB migrations |
| [GMS Service Architecture](docs/architecture.md) | GMS service strategy, product catalogue, warning model, design system lanes |
| [Service and Product Catalogue](docs/internal/service-catalogue.md) | Full definitions for all 13 GMS services — purpose, products, risk frameworks, implementation notes |
| [Warning Operations](docs/internal/warning-operations.md) | Implemented CAP lifecycle, permissions, audit events, public feeds, and gaps |
| [Operations app reference](docs/web/ops-reference.md) | Airport staff screens and the passenger request inbox |
| [Architecture Decisions](docs/adr/) | ADRs for monorepo, auth, database ownership, generated client, deployment, design system, CAP lifecycle |
| [Design System](docs/design-system.md) | Barrels design-system tokens, governance, compliance guide, audit commands |
| [API Development](docs/api/development.md) | FastAPI local development guide |
| [API Testing](docs/api/testing.md) | FastAPI test and validation commands |
| [API Deployment](docs/api/deployment.md) | FastAPI deployment steps |
| [Programme docs](docs/internal/) | GMS planning and governance references (service catalogue, roadmap snapshot, warning operations, compliance traceability) |

### App guides

Every app and most packages have an `AGENTS.md` with their rules, commands and links (config-only packages such as `packages/tsconfig` do not)
(the instruction map is in the root [AGENTS.md](AGENTS.md)). FastAPI:
[apps/api/fastapi/README.md](apps/api/fastapi/README.md).

## Development

### Prerequisites

- Docker & Docker Compose
- Python 3.14 (FastAPI and Python workspace tools; see root `pyproject.toml`)
- Node.js 24 or newer (see root `package.json` engines)
- pnpm 12.18.0 (the pinned `packageManager` in root `package.json`)

### Packages

- **@barrelsgd/admin-kit** - Shared admin dashboard shell and page blocks (ADR-0068).
- **@barrelsgd/api-client** - Shared API client; generate with `pnpm generate:api-client`.
- **@barrelsgd/auth** - Shared auth/session package for web apps.
- **@barrelsgd/bookings-web** - Public booking flow used by the bookings app.
- **@barrelsgd/email-templates** - Shared React Email templates.
- **@barrelsgd/theme** - Shared theme, layout, and preference utilities.
- **@barrelsgd/tsconfig** - Shared TypeScript config.
- **@barrelsgd/ui** - Brand-neutral shared UI primitives.
- **@barrelsgd/gms** - GMS logo, styles, and service presentation.
- **@barrelsgd/cms-migrations** - Runtime dependencies for CMS migrations.
- **@barrelsgd/mutation-testing** - StrykerJS tooling for the weekly mutation run.
- **@barrelsgd/pwa-kit** - Shared kit for the phone apps in `apps/pwa`.

### Code quality

Each app has its own code quality tools:

**API (Python)**

```bash
cd apps/api/fastapi
./scripts/format.sh    # Format code
./scripts/lint.sh      # Lint code
```

**Web (TypeScript)**

`pnpm fix:changed` formats and lints the files you changed (Biome through
Ultracite); `pnpm type-check` checks every package.

### Dependencies

- **Python**: member `pyproject.toml` files with the root `uv.lock` (uv workspace)
- **Web**: per-app `package.json` (pnpm)

## Infrastructure

- `pnpm start` starts shared services from [infra/docker/docker-compose.yml](infra/docker/docker-compose.yml) (Postgres, Adminer, Mailpit) and the FastAPI stack (API, Redis, worker) from `apps/api/fastapi/docker-compose.yml`.
- Use `pnpm stop`, `pnpm status`, and `pnpm reset` from root to control services (see [Scripts](#scripts)).
- For API-only development, start shared infrastructure first and use the
  commands in [docs/api/development.md](docs/api/development.md).

### Environment files

- Shared infrastructure: copy `infra/docker/.env.local.example` to
  `infra/docker/.env.local`.
- FastAPI: copy `apps/api/fastapi/.env.local.example` to
  `apps/api/fastapi/.env.local`.
- Per-app variables and deployment layering: [docs/env.md](docs/env.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the full guide: branching strategy, commit conventions, pre-commit checklist, PR process, and code conventions.

Quick reference:

1. Branch from `dev` → `feature/your-feature-name`
2. Make changes; run `pnpm fix:changed && pnpm type-check` and affected checks before committing
3. Open a PR against `dev` with a [Conventional Commits](https://www.conventionalcommits.org/) title

## License

Proprietary — © 2026 Barrels Grenada. All rights reserved.

All software in this repository, including software built for clients such as
the Grenada Airports Authority (GAA), is owned by Barrels Grenada. Clients use
it under written agreement with Barrels Grenada. Client data, client names and
logos, and documents marked as client-owned (for example `Owner: GMS` or
`Owner: GAA`) belong to the client. Third-party code (see `VENDORED.md` and
per-directory licence files) keeps its own licence.

### Shared dependency versions

Shared dependency versions are defined in `pnpm-workspace.yaml` under the `catalog:` key. Workspace packages reference them with `"package-name": "catalog:"`. To add or change a shared version, edit the catalog and run `pnpm install`.
