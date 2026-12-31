# Verification before promotion

Run `pnpm verify:changed` to run only the gates the diff against `origin/dev`
needs: Biome on changed files, affected Turbo type-check and tests, FastAPI lint
and the changed domains' pytest suites, drift, blast radius, guardrails and docs.
`--dry-run` prints the plan; `--full` runs the whole API suite including the
fuzz tests that are skipped locally by default; `--skip <check>` drops one (for example `api tests`
when no database is reachable); `--base <ref>` changes the comparison. API tests
run through `scripts/agents/api-env.sh`, which supplies the local-development
database settings (values already in the environment win).

## Which API gates a change selects

Lint+types (`ruff check`/`ruff format --check` over `src scripts tests`, then
`mypy src`) runs for any change under `apps/api/fastapi/**/*.py`, under
`apps/api/fastapi/tests/`, or to a dependency manifest. Pytest targets:

| Changed path (under `apps/api/fastapi/`) | Pytest targets |
| --- | --- |
| `src/<domain>/...` | `tests/<domain>/` and `tests/test_<domain>_*.py`; a domain with neither still runs the full suite |
| `src/auth/...` (shared by every request) | Full suite |
| `src/main.py` (wires every domain) | Full suite |
| other `src/*.py` (shared modules) | Full suite |
| `tests/<dir>/...` | `tests/<dir>/` |
| `tests/test_*.py` | That file |
| `tests/conftest.py`, `factories.py`, `database_target.py` | Full suite |
| `pyproject.toml`, `uv.lock` (repo root or API) | Full suite |

`main.py` is also a contract file, so API-client drift runs. The domain selection
is a local fast path: CI (`ci-api.yml`) runs the affected tests on a pull request and
the full suite in the merge queue, and the schemathesis fuzz test (`test_api_fuzz.py`) runs there in its own job.
Run `pnpm verify:changed --dry-run` to see the exact plan, and `--full` to run
everything locally before a risky merge. Unit tests for this selection are in
`changed.test.mjs`.

API pytest runs in parallel. Workers default to CPUs minus two (minimum 1) and
drop to two when the 1-minute load average exceeds the CPU count; set
`PYTEST_WORKERS=<n>` to override. The Schemathesis fuzz test is marked `fuzz` and
deselected by default (`pyproject.toml` addopts); `--full` or `pytest -m fuzz` runs
it, and editing `tests/test_api_fuzz.py` opts it back in automatically. CI runs it
in its own parallel job.

Run `pnpm verify:quick` for lint, types and unit tests. The pre-push hook runs lint
and type-check everywhere, and tests only for the packages changed in the pushed
commits (`pre-push-scope.mjs`). It does not claim backend or deployment acceptance.

From the **host workstation**, with Docker Compose, Node/pnpm, uv and PostgreSQL
client (`psql`) installed:

- `pnpm verify:backend`: temporary PostgreSQL/Redis and parallel Python coverage.
- `pnpm verify:storage`: temporary PostGIS plus real migration/seed/role tests.
- `pnpm verify:collectors`: isolated wxwatch, Sutron and GMS ingestion fixture suites;
  also runs in the devcontainer without Docker. Requires uv and Python 3.14.
- `pnpm verify:release`: quick checks, API-client drift, documentation links,
  guardrails, delivery tests, collectors, backend and storage integration.

The managed backend/storage/release commands refuse to run inside a devcontainer. They create a unique
Compose project, random loopback-only ports and memory-backed database storage.
Their cleanup removes only that project. No existing Compose projects or volumes
are pruned. If interrupted forcibly (SIGKILL or host failure), inspect and remove
only the printed `grenmet-verify-*` project. Missing tools fail verification.

Backend and storage images match their respective CI service images. Redis is
available for backend tests. Nothing connects to staging or production; scheduled
backups remain production-only. These commands do not deploy or publish images.

## `pnpm ci:local`: GitHub CI, locally, with a report

`node scripts/verification/ci-local.mjs` (`pnpm ci:local`) reproduces most of CI as
ordered stages, to catch failures before a push. GitHub CI stays the required gate: a
local pass does not cover what the run's "Not covered locally (GitHub CI only)" list
names. The tool reuses the pieces above rather than copying them: `changed.mjs`
(`apiLintCheck`, the ruff and mypy command), `run.mjs backend` (disposable stack,
`backend.sh` with coverage), `e2e-api.sh` (through `ci-local-browser.sh`, the
steps of `e2e.yml`) and `guardrails/check-coverage.mjs`.

| Stage | Runs |
| --- | --- |
| `preflight` | Docker daemon identity, app ports free (from `docs/ports.md`; the dev stack's 8000, 5432, 6379, 1025, 8025 and SURFACE's 8081-8083, 9000, 3100 are only reported, never bound or stopped), disk, memory, `pnpm install --frozen-lockfile --offline`, the same with `--strict-peer-dependencies` (Peer Dependencies), `uv lock --check` |
| `static` | `pnpm check:ci`, `pnpm type-check`, API ruff and mypy |
| `rules` | `test:guardrails`, `test:delivery`, `check-docker-workspaces`, `test:verification`, the monitoring `unittest`s, `pnpm guardrails --base <merge-base> --head HEAD`, `check-commit-trailers`, the module tier list comparison with the base, `test:docs`, doc links, portfolio, `design-system:check` and `:contrast`, `generate:api-client`, the API checker tests, `check:drift`, API client type-check and build, `check:api-breaking`. The range checks compare the committed range from `git merge-base <--base> HEAD` to `HEAD`, as CI does for a pull request into `dev`; uncommitted changes are not in that range |
| `web` | `pnpm test` |
| `api` | `run.mjs backend` (full suite, coverage XML and HTML) with `VERIFY_CI_ENV=1`, which matches ci-api.yml's test shard: no Redis container and no `REDIS_URL` (the limiter and lockout count in each pytest process, as in CI; one Redis database shared by the xdist workers made step-up and per-account limiter tests fail), `SMTP_HOST`/`EMAILS_FROM_EMAIL` as CI sets them, and `TZ=UTC` (every `ci:local` step runs in UTC like GitHub's runners: in a UTC-4 host zone nine step-up tests fail with 403 `step_up_required`); then `collectors.sh` (Operational Collector Tests) |
| `fuzz` | `run.mjs backend -m fuzz` with the same CI environment; only with `--with-fuzz` or `--only fuzz` |
| `browser` | its own disposable PostgreSQL, Redis and Mailpit containers (images pinned by digest as in `e2e.yml` and the compose files, volumes removed with them, leftovers of a killed run removed by the next one) and API on free ports (the dev stack is untouched), `e2e-api.sh prepare` (migrations and seeds), builds one at a time, every app's Playwright suite (60 s apart, `CI_LOCAL_SUITE_PAUSE`, so the per-minute sign-in limit clears) and `tests/journeys`; API log in `browser-api.log` |
| `coverage` | web `test:coverage` for the floor apps, then `check-coverage.mjs` |

Flags: `--only a,b`, `--from a`, `--keep-going` (default is fail-fast), `--with-fuzz`,
`--list`, `--base <ref>` (default `origin/dev`; the range checks need it fetched).
Output: `reports/ci-local/<short-sha>/` (gitignored) holds one log per stage and
`index.html`, a static page with each stage's status, duration and log and links to
the Playwright and coverage HTML. The end of every run, `--list` and the report print
"Not covered locally (GitHub CI only)", generated from `NOT_COVERED_LOCALLY` in
`ci-local.mjs` (pinned by `ci-local.test.mjs`): CodeQL, dependency-review,
secret-scan, ai-review, rulesets drift, smokeshow, staging-smoke, live-contract,
deploys, the API endpoint ledger, the `alembic upgrade head` smoke and CMS migration
rollback test, the Trivy scan, Docker image builds and smoke, core storage
integration, `openapi.json` freshness, the pull-request UI smoke and SURFACE. Commands run
through `~/.local/bin/heavy` when it exists, with memory caps for the shared 9 GB
agents.slice (`--concurrency=2` type-checks, `NODE_OPTIONS=--max-old-space-size=3072`,
`TEST_WORKERS=3`, `HEAVY_MAX_SECONDS=10800`; any of them already set wins). Run
`pnpm ci:local` directly: each step then gets heavy's three-hour limit. Under a plain
`heavy pnpm ci:local` the outer heavy's one-hour limit covers the whole run, so a plan
with a long stage is refused unless the outer heavy was started with
`HEAVY_MAX_SECONDS=10800 ~/.local/bin/heavy pnpm ci:local` (or
`CI_LOCAL_ALLOW_NESTED=1`). The planner, table and image-pin tests are in
`ci-local.test.mjs`.

## CI and manually managed test services

CI invokes the same scripts, passing explicit disposable service configuration:

- `bash scripts/verification/backend.sh` (PostgreSQL host/user/password required).
- `bash scripts/verification/storage.sh` (`STORAGE_TEST_POSTGRES_URL` required).
- `bash scripts/verification/collectors.sh` (frozen, isolated uv environments;
  sequential suites, no live weather feeds or serial hardware).

Storage verification also runs the CMS editorial workflow suite against its
explicit disposable service, using a UUID schema. It invokes Vitest directly so
Turbo cannot reuse a previous unit-only result. An inherited CMS test database URL
is replaced with the disposable service URL. Editorial failures fail the command.
Normal `pnpm test` remains a unit/component entrypoint and may skip that suite.

The API CI aggregate requires the collector job, including when image selection
omits Docker checks. Local release verification runs the same collector script.

When intentionally using a dedicated test service from the devcontainer, these
scripts can connect to the host-published port. Never supply application-service
credentials. Backend database creation/teardown requires an administrative role
on the disposable instance; ordinary application roles should remain restricted.
Backend uses one worker per CPU in CI (4 on GitHub's standard runners) and two fewer than the CPUs elsewhere (at least one); set `TEST_WORKERS` to override.
CI passes `-m 'not fuzz' --shard i/3` (three jobs) or `-m fuzz` (one job) after the
script name and sets `COVERAGE_DATA_ONLY=1` so each job writes only a coverage data
file for the combining job to merge (see `docs/testing.md`, CI test sharding).
Coverage and JUnit reports are written under `apps/api/fastapi/`.
Backend verification creates and cleans up its own temporary uv environment,
preserving the development `.venv` even when host and devcontainer interpreter
paths differ. It installs the API and GMS collector together for NHC acceptance,
using the frozen lockfile and uv's download cache.

The shared database helper assigns a run identifier before importing application
settings and extends it with the worker identifier. Operations must match that
exact ownership tuple. Normal teardown drops only that database. Abrupt process
failure is additionally contained by the disposable instance lifecycle.

## Acceptance

Local verification, GitHub checks, container builds/scans and staging acceptance
are separate results. A required integration command must fail when its service
or tooling is missing, never report a skipped suite as acceptance. Unit-only CMS
runs may still skip explicitly optional integration tests.

Staging's existing pipeline gates deployment on all required CI and image jobs,
and passes the exact commit to deployment. Keep the existing workflow gate tests.
External branch rules and production promotion remain operator-controlled.

Before promoting these improvements, run the managed backend and storage commands
on the host, verify concurrent runs stay isolated, and review required GitHub PR
checks. No managed Docker execution has been verified from a container without
socket access.

References: [pytest-xdist isolation](https://pytest-xdist.readthedocs.io/en/stable/how-to.html),
[pytest-cov contexts](https://pytest-cov.readthedocs.io/en/latest/contexts.html),
[Turbo caching configuration](https://turborepo.dev/docs/reference/configuration),
[GitHub PostgreSQL services](https://docs.github.com/en/actions/tutorials/use-containerized-services/create-postgresql-service-containers).

See the [repository testing strategy](../../docs/testing.md) for coverage owners,
stage-specific checks and remaining acceptance gaps.
