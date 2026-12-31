# FastAPI conventions

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-21

> Scope: FastAPI backend in `apps/api/fastapi`. Moved out of
> `apps/api/fastapi/AGENTS.md` (#3145) to keep the Codex instruction budget
> free; the short rules stay in that file, the examples and detail live here.

## Two-Layer Model Pattern

**Never collapse DB models and API schemas into one class.**

| Layer | Base class | Location | Purpose |
|---|---|---|---|
| DB model | SQLAlchemy ORM declarative model | `{domain}/models.py` | Table definition |
| API schema | `src.models.BaseModel` | `{domain}/schemas.py` | Request/response shape |

```python
# models.py — DB layer
class LeaveRequest(Base):  # from src.orm import Base
    __tablename__ = "leave_request"
    __table_args__ = {"schema": "hr"}
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"), index=True)
    ...

# schemas.py — API layer (always extend src.models.BaseModel, not Pydantic directly)
# Exception: internal-only Pydantic models (e.g. settings wrappers in config.py) may use pydantic.BaseModel
from src.models import BaseModel

class LeaveRequestCreate(BaseModel):
    leave_type: LeaveType
    start_date: date
    ...

class LeaveRequestPublic(BaseModel):
    id: uuid.UUID
    status: RequestStatus
    ...
```

Services return DB models. Routes always declare `response_model` with a `Public` schema so FastAPI filters and validates the output — internal DB fields never leak:
```python
# service.py — returns the DB model
async def create_leave_request(...) -> LeaveRequest:
    ...
    return leave_request  # SQLAlchemy ORM instance

# router.py — response_model converts it to the API shape
@router.post("/leave-requests", response_model=LeaveRequestPublic, status_code=status.HTTP_201_CREATED)
async def create_leave_request_endpoint(...) -> Any:
    return await service.create_leave_request(...)
```

## SQL first, Pydantic second

Use SQLAlchemy statements to perform filtering, joins, aggregation, pagination,
and database-side JSON shaping. Fetch only the columns needed by the use case;
do not load a graph of ORM objects and then rebuild the same result in Python.
Use Pydantic after the database has produced the result, at the HTTP input and
output seam. This keeps query semantics in PostgreSQL and leaves Pydantic to
validate and serialize API contracts.

## Dependencies

Define `Annotated` type aliases in `dependencies.py`. Never inline `Depends` in route signatures.

```python
# dependencies.py
SessionDep = Annotated[AsyncSession, Depends(get_db)]
CurrentUser = Annotated[User, Depends(get_current_user)]

# router.py — clean, alias-only params
async def my_endpoint(*, session: SessionDep, current_user: CurrentUser, payload: MyCreate) -> Any:
    ...
```

Chain dependencies for permission checks:
```python
async def valid_owned_request(
    request: Annotated[LeaveRequest, Depends(valid_leave_request_id)],
    current_user: CurrentUser,
) -> LeaveRequest:
    if request.user_id != current_user.id:
        raise AuthorizationError()
    return request
```

## Exception Handling

Use `AppException` subclasses in service/dependency layers. Reserve raw `HTTPException` for protocol-level errors (auth, token parsing) in `dependencies.py`.

```python
# services and dependencies — raise typed exceptions
raise NotFoundError("Leave request not found")
raise AuthorizationError("Not allowed to action this request")

# only in low-level auth deps — HTTPException is acceptable
raise HTTPException(status_code=401, detail="Invalid token", headers={"WWW-Authenticate": "Bearer"})
```

Never catch bare `Exception` around route bodies. Catch the specific class; let global handlers handle the rest.

## Route Conventions

```python
@router.post(
    "/hr/leave-requests",
    response_model=LeaveRequestPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Create leave request",
    description="Creates a leave request for the current user.",
    tags=["hr-leave"],
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def create_leave_request_endpoint(
    *, session: SessionDep, current_user: CurrentUser, payload: LeaveRequestCreate
) -> Any:
    return await service.create_leave_request(session=session, current_user=current_user, payload=payload)
```

- Use `*` to make all route params keyword-only.
- Always set `response_model`, `status_code`, `summary`, `description`, `tags`, and `responses`.
- Document errors with the constants in `src/openapi_responses.py`, e.g.
  `responses={**AUTHENTICATED, **NOT_FOUND}`. `tests/test_openapi_contract.py`
  fails any authenticated or path-addressed operation without a documented 4xx.

## Enums

Use `str, Enum` (not `StrEnum`) — kept for consistency with existing enums; `StrEnum` changes `str()` semantics (`str(member)` yields the value, not `Class.MEMBER`), so don't mix the two:

```python
from enum import Enum

class LeaveType(str, Enum):
    VACATION = "VACATION"
    SICK = "SICK"
```

## Settings

Add domain-scoped settings to a `BaseSettings` subclass in `{domain}/config.py`, not to the global `Settings`. Follow the `AuthConfig` pattern in `src/auth/config.py`.

```python
from pydantic_settings import BaseSettings, SettingsConfigDict

class MyDomainConfig(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="MY_DOMAIN_", env_file=".env.local", extra="ignore")
    SOME_KEY: str = "default"

my_domain_settings = MyDomainConfig()
```

## Observability

**Logging** — `src/logging_config.py` configures structured JSON output via `python-json-logger`. Call `configure_logging()` once at startup (already wired in `main.py`). Set `LOG_FORMAT=text` locally for human-readable output, `LOG_LEVEL` to control verbosity.

**No APM agent** — don't add ddtrace or another APM agent: none is provisioned and it slows cold starts. Uptime is Better Stack, errors and cron check-ins are Sentry, counters are `src/operational_metrics.py` (`docs/operations/analytics-monitoring.md`).

**Sentry** — Captures exceptions automatically via `sentry_sdk.init` in `main.py` (API) and `src/worker/main.py` (worker), with the content-minimising policy in `src/telemetry.py`. `logger.error`/`logger.exception` calls are reported too, so never swallow an unexpected exception silently: log it or re-raise. Only `area`, `digest` and `request_id` tags survive scrubbing. Controlled by `SENTRY_DSN`.

**Sentry Logs** — `WARNING` and above also go to Sentry Logs (`enable_logs`, `scrub_sentry_log` in `src/telemetry.py`; off with `SENTRY_LOGS_ENABLED=false`). Only the call's template is sent: pass values as `%s` arguments, never f-strings, because text arguments become `<text>` and numbers stay; emails and long numbers are redacted even from the template. From `extra=`, only internal IDs (`user_id`, `organisation_id`, `actor_id`, `subject_id`, `target_id`, `request_id`), `area` and `error_type` survive. To see a technical value in Sentry, put it in one of those fields (`error_type` for an exception class name). The full line stays on stdout for `docker logs`.

**Domain logging** — Every service file has `logger = logging.getLogger(__name__)`. Log key business events at `INFO` with structured `extra={}` dicts. Log permission denials at `WARNING`.

## JWT

Always use `PyJWT` (`import jwt`). Never use `python-jose`.

```python
import jwt
from jwt.exceptions import InvalidTokenError

payload = jwt.decode(token, settings.SECRET_KEY, algorithms=[ALGORITHM])
```

## Best-practice baseline

This service follows [zhanymkanov/fastapi-best-practices](https://github.com/zhanymkanov/fastapi-best-practices).
Where this file is more specific, this file wins. Checklist for new code:

| Practice | In this repo |
|---|---|
| Domain packages under `src/` with `router/schemas/models/service/dependencies/constants/config/exceptions/utils` | Yes; add only the files a domain needs |
| Explicit module imports across domains | `from src.auth import service as auth_service` |
| `async def` for awaitable I/O; sync SDKs via `run_in_threadpool`; heavy/retryable work to a queue | ARQ worker, not Celery |
| Custom Pydantic base for shared serialization | `src.models.BaseModel`, `UtcDateTime` |
| `BaseSettings` split per domain | `src/<domain>/config.py` with an `env_prefix` |
| Dependencies validate against the DB (e.g. `valid_<thing>_id`), are chained, and rely on per-request caching | Prefer `async` dependencies |
| Same path-variable name for the same resource across endpoints so validators are reusable | e.g. `alert_id`, `product_id` |
| Raise `ValueError` in Pydantic validators | FastAPI turns it into a 422 |
| `response_model`, `status_code`, `summary`, `description`, `tags`, `responses` on every route | Enforced by review and `tests/test_openapi_contract.py` |
| API docs hidden in production | `main.py` sets `docs_url`/`openapi_url` to `None` outside allowed environments — keep it that way |
| DB names: `lower_snake`, singular, grouped prefixes, `_at` for datetimes and `_date` for dates | Explicit index/constraint naming via `src.orm.Base.metadata` |
| Migrations static, reversible, date-slug file names | Main `alembic.ini` uses `%%(year)d-%%(month).2d-%%(day).2d_%%(slug)s` |
| Expand, then contract: a drop, rename, type change or NOT NULL on an existing column needs a `CONTRACT` marker (`docs/api/development.md`) | `tests/test_migration_safety.py` checks migrations not in the baseline; `# migration-safety:` waives locking ops only |
| SQL-first; nested JSON via `func.json_build_object` when it saves Python reshaping | See "SQL first, Pydantic second" |
| Async test client from day one; `dependency_overrides` for external services | Real DB + real JWT for auth |
| Models and main migrations agree | `tests/test_alembic_drift.py` runs `alembic check` on the migrated test database; a new model module goes in `src/model_registry.py` (or its domain manifest), which `alembic/env.py` loads |
| Ruff for lint and format | `./scripts/lint.sh`, `./scripts/format.sh` |

**Intentional deviation:** the separate-database domains (`wxproducts`,
`wxwatch`, `eregister`, `janitorial`, `transport`) use hand-written SQL
migrations named `NNNN_<slug>.py` with namespaced revision IDs
(`<domain>_NNNN`), no autogenerate, and explicitly named indexes and
constraints. Their `env.py` refuses to run against the wrong database. Follow
that style there; use the date-slug autogenerate flow only for the main
database.

## Showing a person's name

A name beside something a person wrote (a byline, log entry, note, report or calendar
entry) comes from `src/auth/shown_names.py`, never from `user.full_name` or a join of
the name columns: an account that never gave a name holds placeholder text there, which
nobody chose to show.

- `name_of(user)` for one loaded account, `names_of(session, ids)` for a list. Both give
  None when there is no name to show, and "Former staff member" for a deleted account.
- `stored_name(text)` for a name an older row saved as text.
- The caller decides what None becomes: null in most responses, "GMS forecaster" on a
  weather product. Never fall back to the email address or username.

Account and staff lists, invitations, HR records, HR and stores requests, signed forms
and the audit log have to say which account it is, so they do not use this rule.

## Anti-Patterns

| Anti-pattern | Fix |
|---|---|
| `requests.get(...)` inside `async def` | Use `httpx.AsyncClient` or `run_in_threadpool` |
| `time.sleep(...)` inside `async def` | Use `await asyncio.sleep(...)` |
| `from jose import jwt` | `import jwt` (PyJWT) |
| Inline `Depends(fn)` in route signature | Define a named `Annotated` alias in `dependencies.py` |
| Route returning a DB model without `response_model` | Set a `Public` `response_model`, or internal DB fields leak |
| Catching `Exception` around route logic | Catch the specific class; let global handlers run |
| Adding domain config to global `Settings` | Create a domain `BaseSettings` subclass |
| Mocking `AsyncSession` in tests | Use `db_async` fixture (real DB) + real JWT fixtures; `dependency_overrides` only for external services or forced errors |
| Streaming a body or file with a session open | `release_before_streaming` first (`src/streaming.py`) |

## OpenAPI contract conventions

- Keep operation IDs stable, unique, and domain-prefixed (`capGetAlert`,
  `hrCreateLeaveRequest`, `authLogin`).
- Use `src.models.BaseModel` for public Pydantic schemas; do not expose ORM
  models directly.
- Use `UtcDateTime` for API datetimes so serialization retains
  `format: date-time`.
- Promote meaningful finite values to named enums; document intentional open maps
  in the OpenAPI guard exemption registry.
- Declare response models, success statuses, summaries, descriptions, and
  realistic error responses on public routes.
- Regenerate `openapi.json` before Kubb and run `pnpm check:drift`; never edit
  generated client files manually.

## Python runtime

The FastAPI project requires Python 3.14 (`pyproject.toml` is authoritative).
The workspace `.venv` used by `uv run` must be created with that interpreter; do not use a
system Python or a stale environment linked to Python 3.13 or earlier. Python
3.14 syntax such as PEP 758's unparenthesized multiple-exception syntax is
intentional. If a syntax check reports errors around that syntax, verify the
interpreter before changing source code. `scripts/lint.sh` fails early when the
active `uv` environment does not match the configured requirement.

## Testing

**Prefer async for new tests.** Use `async_client` and `db_async` from `conftest.py`, never a sync `TestClient` or the legacy sync `client` and `db` fixtures.

```python
@pytest.mark.asyncio
async def test_create_leave_request(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
    db_async: AsyncSession,
) -> None:
    resp = await async_client.post(
        "/api/v1/hr/leave-requests",
        headers=superuser_token_headers_async,
        json={...},
    )
    assert resp.status_code == 201
```

- Tests cannot reach the network: an autouse guard (`tests/network_guard.py`) allows only loopback, the database host and Redis, and fails with the host name otherwise. Mock the call; `@pytest.mark.allow_network` is for the rare exception.
- Authenticate with real JWTs (`superuser_token_headers_async`, `normal_user_token_headers_async`); use `app.dependency_overrides` only for external services or forced error paths (see `TESTING.md`).
- Use a real database (the `db_async` fixture hits the actual DB). Don't mock `AsyncSession`.
- `tests/test_api_fuzz.py` (Schemathesis, marked `fuzz`; skipped by default, CI runs
  it in its own job, locally use `pytest -m fuzz`) calls every GET operation with
  generated inputs as the superuser and fails on any 5xx except 503 (a
  separate-database domain without its database). It found the unbounded
  `page` overflow fixed in `src/pagination.py`; bound every numeric query
  parameter (`le=`) so input never reaches PostgreSQL out of range.
- Claude Code cloud session? `scripts/agents/cloud-bootstrap.sh` (a SessionStart hook) has already started Postgres and Redis on `localhost`, synced `fast-back` and `gms-ingest`, and exported `POSTGRES_SERVER`, `REDIS_URL` and `WXPRODUCTS_DATABASE_URL`, so `scripts/agents/api-env.sh uv run --frozen --package fast-back pytest …` works as is. Run it by hand if a session started without it. Sync both packages (`--package fast-back --package gms-ingest`) or the NHC tests fail with `No module named 'gms_ingest'`.
- Format only the files you own (`ruff format <files>`, `pnpm exec ultracite fix <files>`); a bare `ruff format src alembic` rewrites unrelated migrations.
- Anything the default seed creates (`init_db_async`, for example the public sites `barrels` and `signal`) exists only after the `db_async` fixture runs. A test that posts to the API without `db_async` sees an empty database; add `@pytest.mark.usefixtures("db_async")`.
- Running from the agent dev container? There's no docker CLI and Compose service
  names such as `db` and `grenmet-postgres` are not resolvable there. Run
  `uv sync --frozen --package fast-back --package gms-ingest` once (the NHC
  tests import `gms_ingest`), then override every database/Redis
  host used by the test process:

  ```bash
  POSTGRES_SERVER=host.docker.internal \
  POSTGRES_PORT=5432 \
  POSTGRES_USER=app \
  POSTGRES_PASSWORD=changethis \
  REDIS_URL=redis://host.docker.internal:6379/0 \
  WXPRODUCTS_DATABASE_URL=postgresql://wxproducts:changethis@host.docker.internal:5432/wxproducts \
    uv run --frozen --package fast-back pytest tests/<domain>
  ```

- Local API tests can use a disposable, RAM-backed Postgres: `scripts/agents/test-db.sh up`
  (127.0.0.1:5433; `down` removes it). While it runs, `scripts/agents/api-env.sh` and
  `pnpm verify:changed` use it automatically unless `POSTGRES_SERVER` or `POSTGRES_PORT`
  is set (`TEST_DB_AUTO=0` opts out). About 20% faster on the full suite, about twice as
  fast on one file, and it avoids the shared database's connection limit. Details in
  `docs/api/development.md`.
- In a fresh git worktree there is no `.env.local`; run commands through
  `scripts/agents/api-env.sh` from the repo root (it sets the placeholder
  values above unless you already set them), e.g.
  `scripts/agents/api-env.sh uv run --frozen --package fast-back pytest tests/hr -q`.
- Before pushing API changes, run the touched domains' tests
  (`pytest tests/<domain>/`); the pre-push hook does not run pytest. `pnpm verify:changed`
  parallelises automatically (CPUs minus two, two under high load; override with
  `PYTEST_WORKERS`). If higher worker counts against the shared local Postgres cause
  fixture `TimeoutError`s that are not real failures, lower `PYTEST_WORKERS` (CI uses
  one worker per CPU, 4 on GitHub's runners, per shard). A broad run stops locally: `docs/testing.md`, "Locally".

  The passwords above are local-development placeholders; use the local stack's
  actual values when they differ, and never commit real credentials. The main
  suite creates a run-owned application database. wxproducts migration and
  authoring fixtures create separate disposable `weather_test_*` databases:
  wxproducts migration `0001` intentionally refuses to install beside the main
  application's untracked tables. Do not point either test database at a
  development or production database. See the root `AGENTS.md` → Commands.
