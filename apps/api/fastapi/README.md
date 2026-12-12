# FastAPI Backend (`grenmet-api`)

Containerized FastAPI backend for the Barrels Grenada platform (serving GAA and
GMS). The root `pnpm start`
command orchestrates its Compose stack together with shared infrastructure.

A modular monolith: each domain is a package under `src/` (mount order in
`src/domains.py`, layers in `src/module_layers.py`), most with their own
`AGENTS.md`. The full route list is generated in
[docs/api/routes.md](../../../docs/api/routes.md).

## Quick start

```bash
# From repo root (starts shared infra + API)
pnpm start

# From this directory (API-only — shared infra must already be running)
docker compose -p grenmet-api --env-file .env.local \
  -f docker-compose.yml watch
```

Service endpoints: Swagger `http://localhost:8000/swagger` · ReDoc `http://localhost:8000/redoc` · Adminer `http://localhost:8080` · Mailpit `http://localhost:1080`

See [AGENTS.md](./AGENTS.md) for code conventions, two-layer model pattern, dependencies, and testing.
See [docs/api/development.md](../../../docs/api/development.md) for Docker workflows, seeding, and troubleshooting.
See [docs/api/testing.md](../../../docs/api/testing.md) for test commands and coverage.
