# FastAPI AGENTS.md

Guidance for coding agents working in `apps/api/fastapi/`. Each domain under
`src/<domain>/` may have its own `AGENTS.md` with ownership, invariants, and tests;
read it before editing that domain. End-to-end recipe:
`docs/playbooks/full-stack-feature.md`. New HR form module: `docs/hr/adding-a-form-module.md`
and `docs/hr/forms-inventory.md`. Code examples, the best-practice table, the
anti-pattern table and the long testing notes: `docs/api/fastapi-conventions.md`.

## Commands (from `apps/api/fastapi`; host stack uses `docker compose exec api …`)

```bash
uv run --frozen --package fast-back pytest tests/<domain>/  # tests
uv run --frozen --package fast-back alembic [-c src/<domain>/alembic.ini] upgrade head  # migrations
./scripts/lint.sh  # Ruff + format check + mypy
```

`openapi.json` regeneration: the `api-change` skill. Python 3.14 is required (PEP 758
syntax is intentional); `scripts/lint.sh` fails early on a stale `.venv`.

Hard rules (also in `docs/agents/code-conventions.md`): every `org`/`admin` route uses `require_permission(current_user=…, permission_key=…)` with a key declared in its module's manifest (`src/<module>/register.py`, collected in `src/auth/permissions.py`), in the ADR-0025 zones (`public`/`me`/`org`/`admin`); no sync network calls in `async def` (background work goes to the ARQ worker); never `uv sync --package geonetcast` on the host (devcontainer-first).

## Layout and boundaries

Each `src/<domain>/` has `router.py` (endpoints only), `schemas.py` (Pydantic API shapes on `src.models.BaseModel`), `models.py` (SQLAlchemy 2.0 on `src.orm.Base`), `service.py` (async business logic), `dependencies.py` (`Annotated` aliases), `exceptions.py`, `constants.py`, `config.py`; add only what a domain needs. Shared: `config.py`, `database.py`, `dependencies.py` (`SessionDep`, `CurrentUser`), `domain_manifest.py` (ADR-0031), `domains.py` (`MOUNT_ORDER`), `integration_events.py`, `main.py`.

**Module boundaries (ADR-0077):** every package under `src/` is kernel, platform or product in `src/module_layers.py`. The kernel imports no module; platform modules never import a product; product modules never import another product. Cooperate through a platform hook registered in `register.py`, an integration event, the outbox, or stored IDs, never another module's tables. A new package is classified in the same change in `module-tiers.json`. `tests/test_module_boundaries.py` fails on any new wrong-way import; its allowlist (`tests/snapshots/module_boundaries_allowlist.json`) may only shrink.

**Module names:** plural for collections, capability nouns unchanged; a rename keeps URLs, tags and tables (`docs/agents/code-conventions.md`).

**Integration events (#2886, ADR-0079 decision 6):** the publisher declares an `EventDef` and the consumer an `EventConsumer` in their manifests; `integration_events.publish()` refuses undeclared events and writes one outbox row per consumer, handled once. Rules: `docs/api/integration-events.md`.

Import modules, not symbols, across and within domains (`from . import service`, `from src.auth import service as auth_service`) so route and service names never collide.

## Rules

- **Two layers:** never collapse DB models and API schemas. Services return DB models; routes declare `response_model` with a `Public` schema so internal fields never leak.
- **Signed tokens:** QR codes and links use `src/utils/signed_token.py` (HKDF key, truncated HMAC tag, constant-time `matches`); each use keeps its own purpose string, key info, tag length and expiry so printed or mailed tokens keep verifying. `tests/utils/test_signed_token.py` holds a token from each use made before the move.
- **Commits (ADR-0090):** one commit per unit of work, made by the route, the job or the outbox runner; services only `flush()`, except `end_transaction(session)` before a call to an external host (Async, below). A step that may fail alone runs in a savepoint (`begin_nested()`). What must survive the error that follows, or is one item of a loop, commits by itself and says why: `# commit: <reason>`. `tests/test_commit_ownership.py` fails on any other new commit; its list may only shrink. Never call a service that commits in the middle of a unit.
- **SQL first, Pydantic second:** filter, join, aggregate and paginate in SQLAlchemy, fetch only needed columns, and use Pydantic only at the HTTP seam.
- **Dependencies:** `Annotated` aliases in `dependencies.py`; never inline `Depends` in a route signature. Chain them for permission checks.
- **Errors:** `AppException` subclasses in services and dependencies; raw `HTTPException` only for protocol-level auth errors. Never catch bare `Exception` around route bodies.
- **Routes:** keyword-only params (`*`); always set `response_model`, `status_code`, `summary`, `description`, `tags`, `responses`. Document errors with the constants in `src/openapi_responses.py` (`responses={**AUTHENTICATED, **NOT_FOUND}`); `tests/test_openapi_contract.py` fails an authenticated or path-addressed operation without a documented 4xx. Operation IDs are stable, unique and domain-prefixed; use `UtcDateTime` for API datetimes; name meaningful finite values as enums.
- **Async:** `async def` for awaitable I/O, `def` for sync-only libraries, `run_in_threadpool` for one sync call, the ARQ worker (`src/worker/`) for CPU-heavy or retryable work. `BackgroundTasks` only for droppable work under one second. A call to an external host (Stripe, S3, Resend, Turnstile) never runs inside an open transaction (#2596): read, `await end_transaction(session)` from `src/db_io.py`, call, then write in a short second transaction with an idempotency key. Fakes call `assert_no_open_transaction(session)`. Stream a body or file only after `release_before_streaming` (`src/streaming.py`).
- **Enums:** `str, Enum`, not `StrEnum`; do not mix.
- **Settings:** domain settings go in a `BaseSettings` subclass in `{domain}/config.py` (pattern: `src/auth/config.py`), never the global `Settings`.
- **JWT:** `PyJWT` (`import jwt`), never `python-jose`.
- **Status columns:** every stored status is listed with a decision in `tests/test_state_machine_inventory.py`: a lifecycle with rules has one transition table (the domain's `transitions.py`) and every later write goes through its `move_*` guard; others say why they have none, and a lifecycle still checked where written is marked `IN_PLACE`. A new status column, or one assigned outside the listed files, fails the test until listed. Pattern: `src/stores/transitions.py` with `tests/stores/test_requisition_transitions.py`. Refactors keep status code, message and check order.
- **Bound every numeric query parameter** (`le=`) so input never reaches PostgreSQL out of range (`src/pagination.py`); `tests/test_api_fuzz.py` (Schemathesis, `-m fuzz`, own CI job) fails on any 5xx except 503. Write methods are fuzzed nightly (`FUZZ_WRITES=1`, `.github/workflows/fuzz-writes.yml`) only against the run's own throwaway database (`require_throwaway_target` refuses anything else) with a deny list for routes with outside effects; the deny list is derived from `tests/test_outbound_http_inventory.py` (`tests/fuzz_deny.py`), and a route with another outside effect (email, files, refunds) goes on `EXTRA_DENIED`.
- **Migrations:** main database uses autogenerate with date-slug names, static and reversible. Expand, then contract: a drop, rename, type change or NOT NULL on an existing column needs a `CONTRACT` marker (`docs/api/development.md`; `tests/test_migration_safety.py`, `# migration-safety:` waives only locking ops and a constraint's new name). The separate-database domains (`wxproducts`, `wxwatch`, `eregister`, `janitorial`, `transport`) use hand-written `NNNN_<slug>.py` migrations with `<domain>_NNNN` revision IDs, no autogenerate, named indexes and constraints; their `env.py` refuses the wrong database. `tests/test_alembic_drift.py` runs `alembic check`; a new model module goes in `src/model_registry.py` or its domain manifest.
- **Docs hidden in production:** `main.py` sets `docs_url`/`openapi_url` to `None` outside allowed environments; keep it so.

## Observability

Structured JSON logging (`src/logging_config.py`; `LOG_FORMAT=text` locally). Never log passwords, codes, tokens, typed text, or HR and security report contents; name people by internal ID. Every service file has `logger = logging.getLogger(__name__)`; log business events at `INFO` with `extra={}`, permission denials at `WARNING`. Never swallow an unexpected exception: log or re-raise (`logger.error`/`exception` reach Sentry). No APM agent (ddtrace): uptime is Better Stack, errors and cron check-ins are Sentry, counters are `src/operational_metrics.py` (`docs/operations/analytics-monitoring.md`).

Sentry content is minimised by `src/telemetry.py`; only `area`, `digest` and `request_id` tags survive. `WARNING` and above also go to Sentry Logs: pass values as `%s` arguments, never f-strings (text arguments become `<text>`; emails and long numbers are redacted). From `extra=` only `user_id`, `organisation_id`, `actor_id`, `subject_id`, `target_id`, `request_id`, `area` and `error_type` survive; put a technical value in one of those (`error_type` for an exception class name).

## Testing

- Async tests with `async_client` and `db_async` from `conftest.py`; never a sync `TestClient` or the legacy `client`/`db`. Use a real database and real JWTs (`superuser_token_headers_async`, `normal_user_token_headers_async`); `app.dependency_overrides` only for external services or forced error paths (`TESTING.md`). Do not mock `AsyncSession`.
- No network: `tests/network_guard.py` allows only loopback, the database and Redis; mock the call (`@pytest.mark.allow_network` is the rare exception).
- Default seed data (`init_db_async`, e.g. sites `barrels` and `signal`) exists only after `db_async` runs; a test posting to the API without it needs `@pytest.mark.usefixtures("db_async")`.
- Fresh worktree on the host: run through `scripts/agents/api-env.sh` from the repo root; the optional RAM-backed Postgres via `scripts/agents/test-db.sh up` (host only, 127.0.0.1:5433, used automatically while running). The agent dev container has no Docker CLI, so `test-db.sh up` fails there; use the host-database override in `docs/api/fastapi-conventions.md` ("Running from the agent dev container"). Cloud sessions are bootstrapped by `scripts/agents/cloud-bootstrap.sh`; sync both `fast-back` and `gms-ingest`. Env block and worker counts: `docs/api/fastapi-conventions.md`, `docs/api/development.md`.
- Format only files you own (`ruff format <files>`); a bare `ruff format src alembic` rewrites unrelated migrations.
- After any `schemas.py` edit run `pytest tests/test_schema_datetime_guard.py -q` (seconds, #4119): a new `dict[str, Any]` or `dict[str, str]` field fails it in CI otherwise. Prefer a typed model; add a `MAP_TYPE_EXEMPTIONS` entry only for genuinely opaque data. More CI-only checks to run locally: `api-change` skill step 7.
- Run the touched domains' tests (`pytest tests/<domain>/`) before pushing; the pre-push hook does not run pytest. Leave several large domains or the whole suite to CI: such a run stops at the start (`docs/testing.md`, "Locally"). Never point a test database at a development or production database.
