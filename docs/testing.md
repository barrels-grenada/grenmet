# Repository testing strategy

End-to-end journeys (browser to API, database, worker and email), the release gate and the flake policy follow [ADR-0081](adr/0081-end-to-end-testing-strategy.md); the rest of this page is the per-surface guide.

**Status:** Active reference

**Owner:** Barrels Grenada engineering

**Last updated:** 2026-12-17

## Which test do I write?

Start here. Find your change in the first column; the rest of the row says what
to write, where it goes, how to run it and which CI job will run it. Commands
run from the repository root unless noted. Each new feature or logic change
ships with its tests in the same pull request.

| If you changed... | Write | It lives in | Run it locally | CI job that runs it |
| --- | --- | --- | --- | --- |
| API logic, a route, a permission, a model | A pytest domain test that calls the route with HTTPX against a real Postgres | `apps/api/fastapi/tests/<domain>/test_*.py` | `scripts/agents/test-db.sh up`, then in `apps/api/fastapi`: `../../../scripts/agents/api-env.sh uv run --frozen --package fast-back pytest tests/<domain>` | `API Tests (shard i/8)` in `ci-api.yml` (a pull request that touches one domain runs only the affected tests) |
| A function or hook in a web app or shared package | A Vitest unit test next to the file (`*.test.ts`) | `apps/web/<app>/src/`, `packages/<pkg>/src/` | `pnpm --filter <package name> test` | `TypeScript Tests` and `gaa-admin Tests` in `ci-web.yml`; `Coverage floors (<app>)` for the apps that have a floor |
| A React component or interaction | A Vitest test with Testing Library (`*.test.tsx`) | Next to the component | Same as above | Same as above |
| A page or flow inside one web app | A Playwright journey tagged `@journey-<name>`, plus `@smoke` if it must run on every pull request | `apps/web/<app>/e2e/*.spec.ts`, `apps/pwa/<app>/e2e` | `scripts/verification/e2e-api.sh` to start the journeys API, then that app's Playwright config (`docs/web/development.md`, "Browser journeys") | `Browser journeys` in `e2e.yml` |
| A flow that crosses apps (sign-in then another app, account or janitor flows) | A journey in the shared journeys folder | `tests/journeys/<name>/` (`account`, `janitor`, `admin`, `gmsdash`) | `pnpm exec playwright test -c tests/journeys/<name>/playwright.config.ts` against the journeys API | `Browser journeys` in `e2e.yml` (account and janitor today) |
| Something only a deployed environment shows (hosts, redirects, real email links) | A read-only staging spec | `tests/staging/*.spec.ts` | `pnpm e2e:staging` (needs the `STAGING_E2E_*` variables) | `Staging journeys` in `staging-smoke.yml`, after each staging deploy |
| Page layout, colour or focus on a public or signed-in page | An axe-core check with `blockingAxeViolations` from `tests/kit/axe.ts`, inside a journey | `apps/web/<app>/e2e/*a11y*.spec.ts`, `tests/staging/a11y.spec.ts` | Same as the journey it sits in | `Browser journeys` (journeys stack) and `Staging journeys` (staging) |
| An API route's shape, a request or response field | Nothing by hand: regenerate `openapi.json`, then the client and routes (`pnpm generate:api-client`, `pnpm generate:api-routes`) and commit the result | `apps/api/fastapi/openapi.json`, `packages/api-client/src/gen/` | `pnpm check:drift`, `pnpm check:api-routes` | `Repository Drift` in `ci-web.yml`, the API client workflow (`ci-api-client.yml`) and `API Endpoint Ledger` in `ci-api.yml` |
| A repository rule, a script in `scripts/`, an agent or CI config | A `node --test` file beside the script | `scripts/**/*.test.mjs` | `pnpm test:guardrails` (rules and agents), `pnpm test:delivery` (CI, production and ops scripts), `pnpm test:docs` (docs checks) | `Repository Guardrails` and `Repository Drift` in `ci-web.yml` |
| A code or calculation (SYNOP, BUFR, METAR, humidity) | A Hypothesis property test, with example tests for known cases | `apps/api/fastapi/tests/test_eregister_properties.py` and its domain | The pytest command above | `API Tests (shard i/8)` |

Rules of thumb:

- Write the smallest test that would have caught the bug: a unit test before a
  browser journey, a domain test before a staging spec.
- A bug fix starts with a test that fails for the bug.
- Code that works out a date or an hour is tested at the awkward moments too (year
  end, month end, midnight in Grenada, 29 February): use the table
  `packages/gms/src/awkward-moments.cases.json`, which the staff pages and the API share.
- Do not make a test pass by skipping it. A skip needs an issue number and a
  review date in its reason (`(#1234, review by 2027-01-31)`); the owner of the
  skip is the issue.
- `pnpm verify:changed --dry-run` lists the gates your diff needs;
  `docs/agents/workflow.md` has the blast-radius table.

## Purpose

Verify the behavior of the whole repository: web apps, FastAPI and workers,
shared packages, collectors, operational applications, deployment tooling and
configuration. A passing build, a passing unit suite and successful deployment
are different evidence. Report which checks ran, which used cached results,
which skipped, and which could not run.

Tests cannot establish that a missing requirement was implemented. Compare
routes, callers, documentation and operational requirements before treating
current behavior as correct. Track unknown requirements explicitly.

## Tools and responsibilities

| Surface | Appropriate checks |
| --- | --- |
| FastAPI | pytest/HTTPX requests, real isolated PostgreSQL databases, real authentication, permissions, persistence, validation, state transitions and failure handling |
| Worker and external integrations | Job behavior, retries, duplicate delivery and failure recovery; deterministic substitutes at external boundaries, plus separately scoped integration checks |
| Shared TypeScript logic | Vitest through exported behavior; consumer tests may cover shared modules |
| React interactions | Testing Library with user actions, accessible queries and observable results; MSW for controlled HTTP responses |
| Next.js workflows | Playwright against a running application for authentication, server rendering and complete browser-to-API flows |
| Codes and calculations (SYNOP, BUFR, IWXXM, METAR, humidity, pressure) | Hypothesis property tests (`apps/api/fastapi/tests/test_eregister_properties.py`): round-trips, physical bounds and an independent decoder over generated readings, derandomised in CI; keep example tests for known cases and pin every shrunk failure as one |
| Generated API client | OpenAPI drift and serialization/error/credential-isolation tests; do not edit generated code |
| Payload CMS | Access rules, real database editorial workflows, migrations, public content and media behavior |
| Configuration-only packages | Consumer type checks, configuration validation and runtime image checks; no artificial unit suite required |
| Collectors | Existing pytest/unittest suites with recorded or synthetic weather input, temporary output and simulated network/hardware failures |
| SURFACE | Its Django test suite and dedicated PostGIS integration checks for maintained custom behavior; CI runs them in the built deploy image when SURFACE changes (`.github/workflows/ci-surface.yml`, see `VENDORED.md`) |
| wis2box | Configuration and supported runtime ingestion/publication/recovery checks; software runs from upstream images |
| geonetcast and notebooks | Representative input/output and scientific invariants for operational transformations; classify exploratory notebooks separately |
| Repository scripts | Existing Node/Python tests for guardrails, environment rendering, migration orchestration, backups and verification lifecycle |

Do not add a runner to every package simply for consistency. Identify the owner
of each important behavior and the suite that verifies it. Avoid retesting
upstream UI libraries unless our composition or custom behavior introduces risk.

## Verification by stage

| Stage | Checks and limits |
| --- | --- |
| Local editing | Focused tests, formatting and types; watch mode where useful |
| Local release verification | Disposable backend/storage integration, drift and repository checks; run managed Docker commands on the host |
| Dev and pull-request CI | Unit/component/API/integration checks, contract drift, lint/types, required aggregate gates |
| Docker build | Check actual runtime imports, entrypoints, assets, migration dependencies and image vulnerabilities |
| Staging | Deployed readiness and representative authenticated workflows using owned synthetic data; verify PDF generation, storage and cross-app authentication |
| Browser journeys (pull requests) | The `Browser journeys` workflow (`.github/workflows/e2e.yml`) runs each app's `apps/web/<app>/e2e` Playwright suite against the API started from source and production builds of auth, bookings, cap, gaa-admin and gms: password sign-in with the seeded first superuser, a guest booking and its manage link, desk caching, the staff sign-in redirect, the public weather pages and the gate scanner (`apps/pwa/printix/e2e`, built with the API address and served by `vite preview`: pair, type a ticket number, admitted once, then refused as already admitted; the event, ticket and pairing come from `src/ticketing/e2e_seed.py`, run by `e2e-api.sh prepare`). The Salesbus driver's day (`apps/pwa/salesbus/e2e`, answered by the test, no API stack) and the shared account and janitor journeys (`tests/journeys/account`, `tests/journeys/janitor`) run in the same workflow. Not required yet; a booking with a deposit (emailed code, Stripe) is not covered. Running it locally: `docs/web/development.md`, Browser journeys |
| Staging journeys | `tests/staging/` (Playwright, `pnpm e2e:staging`), run after each staging deploy by the Staging Smoke workflow on the commit staging deployed (not the default branch's copy). The run reads the deployed release from the API ready response (`release`), stops untested when it is not that commit, and fails as "staging changed" if a deploy lands mid-run (#3063, the end-to-end testing decision (#3077)): a read-only smoke of the maintained sites (`sites.spec.ts`, hosts in `sites.ts`: barrels.gd, Commit, Babydoll and Elections on Cloudflare Pages are read in production, GET only, tagged `@production-site` and run only by the non-gating `production-sites` job (`SITE_SMOKE=production`; the release gate skips them, #3306), matching the page title and main landmark rather than copy, with analytics requests blocked so the run sends no analytics and is not counted as a visitor; docs, CMS, MBIA and Signal on staging; #2903), public pages on desktop and phone with no page errors or broken images, the issued-products RSS, sign-in and the staff-portal redirect, and in every journey an automatic page-health check (`page-health.ts`, the auto fixture `pageHealth` in `staging.ts`): the journey fails on an uncaught page error, a console error, a CSP violation, or a failed or 5xx request to a `barrels.gd` host, listing each message and URL; a small reviewed allowlist covers third-party noise only, `test.use({ pageHealthExpectedStatuses: [404] })` covers a journey that asserts a real 404, and `test.use({ pageHealthOptOut: "reason" })` opts out with a stated reason, a read-only signed-in journey (needs the `STAGING_E2E_EMAIL`/`STAGING_E2E_PASSWORD` secrets, #933, and `STAGING_E2E_TOTP_SECRET` while the test account has two-step verification on, #2899), axe-core WCAG 2.1 A/AA checks on the homepage, alerts, issued forecasts and sign-in, and (#2904) light and dark axe checks of the public pages of cap, gmsdash, admin, docs, Signal and MBIA, failing on serious and critical findings only. A read-only auth journey (`auth-sign-out.spec.ts`, `@journey-auth-sign-out`, #3748): password sign-in, sign out, and a protected page asks for sign-in again (it ends this browser's session only, so it cannot sign out the other journeys sharing the test account; email-code sign-in stays on the journeys stack, no staging mailbox). Two phone-app journeys (#2697, `pwa-app.ts`): Shop Keeper signs in through auth, records a one-dollar cash sale and voids it (`shopkeeper-sale.spec.ts`, `@journey-shopkeeper-sale`; a write to the test account's own business), and Salesbus signs in and opens Today, read-only (`salesbus-today.spec.ts`, `@journey-salesbus-today`); both need the test account to belong to a business with that app on, and skip or (release gate) fail without the account. Read-only signed-out permission checks of the cap desk and gmsdash on staging (`cap-desk-signed-out.spec.ts`, `gmsdash-signed-out.spec.ts`: a signed-out visit goes to sign-in and shows no staff page; #2902). Read-only signed-out journeys for GMS Admin (`gms-admin-signed-out.spec.ts`), Events beyond its home page (`events-signed-out.spec.ts`) and HR (`hr-signed-out.spec.ts`, skips while `hr.` is only an edge redirect): the entry page and each protected page reach the Barrels sign-in with no page errors or broken images. Signed-in staff pages need the throwaway journeys stack, not staging: the cap desk board and new warning (`apps/web/cap/e2e/`, `@journey-cap-desk-board`, `@journey-cap-desk-new-warning`, #2902) and the GMS portal (gaa-admin). The gmsdash signed-in journeys (dashboard, meteogram) are held until gmsdash joins `e2e.yml` (owner-merge, #2902). Admin is not covered yet. Automation finds roughly a third of WCAG issues; keep a manual keyboard and screen-reader pass before releases |
| Production | Safe readiness/public checks, release-linked error monitoring and operational alerts; no general mutation/fuzzing suite against live business records |
| Scheduled operations | Restore drills, broader security checks and performance testing against designated test targets |

Mutation testing (#3277, #3294) changes the code under test and counts how many changes a test catches. The frontend side is StrykerJS on `packages/auth`, weekly (`.github/workflows/mutation-testing.yml`, baseline score 61.06%). The API side is Cosmic Ray, nightly (`.github/workflows/mutation-api-nightly.yml`): mutmut cannot run because the API imports everything as `src.*`, and Cosmic Ray, run from `apps/api/fastapi`, does not mind. Scope and test command are in `apps/api/fastapi/mutation/cosmic-ray.toml` (first module: `src/utils/signed_token.py`; widen one module at a time, pairing it with its fast tests). Locally, from `apps/api/fastapi`: `cosmic-ray init mutation/cosmic-ray.toml mutation/session.sqlite`, then `cosmic-ray baseline mutation/cosmic-ray.toml`, `cosmic-ray exec ...`, `cr-rate mutation/session.sqlite` (the share of survivors) and `cr-report mutation/session.sqlite --surviving-only`, each prefixed with `uv run --frozen --package fast-back`. Both runs only report; there is no failing threshold yet.

### Whole-CI rehearsal on marcus100: `pnpm ci:local`

`pnpm ci:local` runs most of the checks GitHub CI runs, in CI order, on this machine,
to catch failures before a push. It is a rehearsal, not a replacement: GitHub CI
stays the required gate, and a local pass says nothing about the checks it lists
under "Not covered locally (GitHub CI only)". Stages: `preflight` (Docker daemon
identity, free ports, disk and memory, frozen and strict-peer lockfiles), `static`
(Biome, type-check, ruff and mypy), `rules` (guardrail, delivery, verification,
monitoring and docs tests, the range guardrails, commit trailers, Docker workspace
and module tier list checks against `--base`, design-system drift and contrast,
client drift, type-check and build, breaking-change check), `web` (`pnpm test`),
`api` (the full FastAPI suite with coverage on a disposable PostgreSQL, with CI's API
environment: no `REDIS_URL`, the same mail settings, UTC like GitHub's runners; then the collector suites),
`fuzz` (optional), `browser` (its own disposable PostgreSQL, Redis and Mailpit at
CI's pinned image digests, `e2e-api.sh prepare`, the app builds and each Playwright
suite) and `coverage` (the floors). It stops at the first failure; `--keep-going`
runs on, `--only static,rules` or `--from api` narrows it, `--with-fuzz` adds the
fuzz stage, `--base <ref>` sets the base the range checks use (default `origin/dev`;
fetch it first) and `--list` prints the plan and the not-covered list. Each stage
runs through `~/.local/bin/heavy`, writes `reports/ci-local/<short-sha>/<stage>.log`
and the run ends with `reports/ci-local/<short-sha>/index.html` (stage, status,
duration, log, links to the Playwright and coverage HTML). The final summary and the
report both print the "Not covered locally (GitHub CI only)" list from one table in
`ci-local.mjs`, which a unit test pins: CodeQL, dependency-review, secret-scan,
ai-review, rulesets drift, smokeshow, staging-smoke, live-contract, deploys, the API
endpoint ledger, the `alembic upgrade head` smoke and CMS migration rollback test,
the Trivy scan, Docker image builds and smoke, core storage integration,
`openapi.json` freshness, the pull-request UI smoke and SURFACE. Run `pnpm ci:local`
directly: it wraps each step in `heavy` itself with a three-hour limit. Started under
a plain `heavy` (one-hour limit) a long run is refused; use
`HEAVY_MAX_SECONDS=10800 ~/.local/bin/heavy pnpm ci:local`. Details:
`scripts/verification/README.md`.

Share scripts where the checks are equivalent. Keep separate commands where
infrastructure, credentials, side effects or purpose differ. Required checks must
fail when required services/configuration are missing. An optional local skip
must not be reported as integration acceptance.

Images are built once on `dev` and the same digests are promoted to staging and
production ([deployment](deployment.md#pipeline-overview)). Delivery checks image
revision/environment labels and resolves digests before startup.
Source-controlled workflows and GitHub's externally configured required checks
both matter. Review them together after changing job names or aggregate gates.

## Writing useful tests

For a bug, first reproduce the observed failure in a test. For new behavior,
agree on the expected result, write one failing test, implement it, then refactor
while keeping it passing. This is the TDD loop; it is useful without requiring
that every existing test was historically written first.

Prefer assertions about results, permissions and state visible through supported
interfaces. Direct database assertions are appropriate for database constraints,
migrations and persistence guarantees. Avoid coupling ordinary behavior tests
to private helper calls or exact incidental markup.

Use real internal paths when testing integration. Control time, randomness,
network services and hardware at explicit boundaries. A component test that
mocks its server action verifies that component, not backend authorization or
the complete workflow. Keep both kinds of evidence where the risk warrants it.

Test success and meaningful rejection paths: another user's records, expired
sessions, invalid input, conflicting revisions, duplicate requests, downstream
failure and partial work. Test data must be isolated between runs. Never use a
normal development, staging or production database as a disposable test target.

Coverage reports help locate unexecuted code. They do not prove requirements,
assertion quality or permission coverage. Do not pursue an arbitrary percentage
by adding tests that merely repeat the implementation.

## Writing browser tests

Rules for Playwright specs in `apps/**/e2e` and `tests/staging` (the end-to-end testing strategy (#1259)). The
mechanical ones are enforced by `node scripts/testing/check-browser-tests.mjs`,
which `pnpm test:guardrails` runs.

- **Locators.** `getByRole` and `getByLabel` first, then `getByText`. Use `getByTestId` only for a `data-testid` the app states as a contract. No CSS or XPath (`page.locator("...")`, `page.$`, `waitForSelector`): they break when markup changes and say nothing about what a person sees.
- **Waiting.** Wait for a state with an `expect` assertion or `expect.poll`. No `waitForTimeout`: a fixed sleep is either too short (flaky) or too long (slow).
- **No `.only`.** A committed `.only` skips every other test in the run.
- **`@smoke` runs on pull requests (#3067).** `.github/workflows/e2e.yml` runs only the apps a diff can affect (`scripts/ci/select-journeys.mjs`, the image-selection mapping plus the phone apps) and, on a pull request, only tests tagged `@smoke` (`--grep @smoke`); every other event runs every app's whole set. Tag a journey `tag: ["@journey-<name>", "@smoke"]`; the salesbus driver's day (`apps/pwa/salesbus/e2e`) is wired in here.
- **One journey per file.** Name it with a tag on the file's tests, for example `test.describe("Sign-in page", { tag: "@journey-sign-in" }, ...)`. A `*.spec.ts` without an `@journey-<name>` tag fails the guard (setup and helper files are not specs).
- **Fixtures over page objects.** Share set-up, accounts and data as Playwright fixtures (`tests/kit`: `docs/web/development.md`, "The shared Playwright kit"). Keep helpers shallow; do not wrap a whole page in a class.
- **Sign in once, through the API.** Use the kit's storage state, not a page sign-in, except in the dedicated sign-in and two-step specs.
- **Every user-facing feature ships a journey, or says why not.** State which journey covers the change, or the reason there is none (for example "copy change only"), in the pull request body.
- **Healer output is code.** A change Playwright's healer or an agent proposes to a test gets the same review as any code: check it still asserts what a person would see, and that it did not relax an assertion or add a wait to turn a test green.

Existing violations are listed in `scripts/testing/browser-test-baseline.json`. The
list may only shrink: a new hit fails, and so does a fixed hit still listed (run
`node scripts/testing/check-browser-tests.mjs --update` after fixing one). The guard also compares the list with the one on the merge-base with `origin/dev`: a count or entry that rose fails, so `--update` cannot be used to add hits. It reads code, not values: a selector held in a variable (`const card = ".card"; page.locator(card)`) is not seen, so reviewers still look for it. Every app's Playwright config sets `forbidOnly: Boolean(process.env.CI)`, so a stray `.only` also fails the CI run. Retries and quarantine: "Flaky tests" below.

## Coverage floors

Line and branch floors live in `scripts/guardrails/coverage-baseline.json`:
the API and each web app listed there. Read the current floors in that file;
measured values and their
source are in [quality-score](quality-score.md), which does not list every app
here (it has no admin row and marks events as not measured).

Where each floor is enforced:

- **API, in CI.** `ci-api.yml` runs the backend suite as four parallel
  `test-shard` jobs (see [CI test sharding](#ci-test-sharding)), each measuring
  coverage with pytest-cov but writing only a data file
  (`COVERAGE_DATA_ONLY=1` in `scripts/verification/backend.sh`). The `coverage`
  job downloads the four data files, runs `coverage combine`, writes
  `coverage.xml` and the HTML report, and then runs
  `node scripts/guardrails/check-coverage.mjs --only api`. A drop below the
  floor fails that job. Combining is the only correct approach for shards: each
  shard sees a fraction of the suite, so a per-shard floor would always fail and
  an average of percentages is not the union of covered lines. The fuzz job's
  data is merged too, so the measured coverage equals the old single-job run.
  Coverage is branch-aware (`branch = true` in
  `apps/api/fastapi/pyproject.toml`); the floor check uses the Cobertura line and
  branch rates, so no separate `fail_under` is set in pyproject.
- **Web, locally.** Each app in that file sets `coverage.thresholds` in its
  `vitest.config.ts`, so `pnpm --filter <app> test:coverage` (or `vitest run --coverage`)
  fails below the floor. `pnpm coverage:check` then compares the
  `coverage/coverage-summary.json` reports with the baseline. Apps without a report
  are skipped.
- **Web, in CI.** `ci-web.yml` runs the `web-coverage` job: one matrix entry per
  app in `coverageApps` (`scripts/ci/select-images.mjs`: `admin`, `auth`, `bookings`, `cap`, `events`, `gms`, `gmsadmin` (gaa-admin),
  `gmsdash`, `mbia`, `signal`), each running `pnpm -C <app> run test:coverage` and then
  `node scripts/guardrails/check-coverage.mjs --only web`. It runs beside the
  TypeScript Tests job, which excludes these apps: `web-coverage` is their only
  vitest run (#3267), except gaa-admin, which also runs in the sharded
  `gaa-admin Tests` jobs. It is part of the `build` aggregate gate. Which apps a
  run measures is decided in `scripts/ci/select-images.mjs` (`narrowCoverage`
  and the entry point's reuse of earlier results). A pull request into dev
  measures the apps whose image its diff selects, and every app when a path is
  one the web tests read (API sources, the contract, the generated client,
  `docs/ports.md`) or is code that no web image owns. Every other run of the web
  tests measures every app: the merge queue, a dev push the queue did not test,
  and a promotion PR that cannot reuse dev's results. A run that selects no web
  tests (a documentation-only diff, for example) measures none, and neither does
  a run that reuses earlier results: a dev push the merge queue already tested,
  or a promotion PR whose tree passed on dev. A skipped matrix leaves the gate
  green only when selection succeeded.
- **gaa-admin's coverage run** is the slowest: 281 test files, 7 min 33 s of tests
  in a CI job of 8 min 32 s on 22 Dec 2026, against the job's 20-minute timeout.
  If it outgrows the job timeout, shard it with
  `vitest run --coverage --shard=i/n --reporter=blob` and merge in a final job with
  `vitest --mergeReports --coverage`; do not check a floor per shard.

## Endpoint ledger

Every operation in the API's OpenAPI document should be called by at least one test
(#3062). While `API_COVERAGE_LEDGER_DIR` names a directory, `tests/endpoint_ledger.py`
records the method and full route template of each request a test sends to
`src.main:app`, through any client. A request counts when a route handled it, whatever
the status (a 403 test still exercises the route); a path that matched no route does
not. The two whole-app sweeps (`tests/test_routes_require_auth.py` and the fuzz suite)
call every route with dummy input, so they are not recorded. Each pytest process writes
`ledger-<pid>.json`, so xdist workers and CI shards combine by sharing a directory.

```bash
cd apps/api/fastapi
API_COVERAGE_LEDGER_DIR=/tmp/ledger ../../../scripts/agents/api-env.sh uv run --frozen --package fast-back pytest tests/hr -q
uv run --frozen --package fast-back python -m tests.endpoint_ledger report /tmp/ledger --module hr
uv run --frozen --package fast-back python -m tests.endpoint_ledger check /tmp/ledger   # CI form
```

`report` prints covered and uncovered counts per module (and the operations of one
module with `--module`). A partial run lists everything it did not run as uncovered, so
read the one module you ran. `check` runs on the combined files of a full run and fails
when an operation is neither called nor on the allowlist (a new route needs a test), or
is on the allowlist but now called (a stale entry).

The allowlist, `tests/endpoint_ledger_allowlist.txt`, holds today's uncovered
operations, one `METHOD /path` per line. It may only shrink: to shrink it, write a
test that calls the operation and delete its line. Never add a line to make `check`
pass. To regenerate it from a full run (only when reviewing a justified change):
`python -m tests.endpoint_ledger write-allowlist /tmp/ledger`. The unit tests in
`tests/test_endpoint_ledger.py` cover the recorder, the comparison and that the list
names only existing operations. In CI each non-fuzz test shard writes its ledger and
uploads it; the `API Endpoint Ledger` job in `ci-api.yml` merges them and runs `check`
(#3111), so it runs on every pull request that runs the API suites.

### Partial check

`check` needs the whole suite. After a run of a subset of the tests (a targeted pull
request), use the sound form, which never fails a route merely because it was not run:

```bash
git show origin/dev:apps/api/fastapi/openapi.json > /tmp/base-openapi.json
uv run --frozen --package fast-back python -m tests.endpoint_ledger check /tmp/ledger --partial --base-openapi /tmp/base-openapi.json
```

It fails on (1) an allowlisted operation that a test in the run called (stale entry:
delete the line) and (2) an operation in `openapi.json` but not in the base one that no
test in the run called and the allowlist does not name. The merge-queue `check` stays
the full gate.

## CI test sharding

CI splits the two slowest suites into parallel jobs on free runners; sharding
only changes wall time.

**Job scope.** On dev PRs and dev pushes, `selectJobs` in
`scripts/ci/select-images.mjs` skips the test suites only when a diff touches
nothing but documentation, root markdown, agent or editor configuration, or
SURFACE (which has its own job). Code changes run both the API and web suites,
because each side's tests read the other's files. Collector tests run only for
collector sources, Python manifests or unrecognised paths. Promotion PRs, main
pushes and deployment runs always run every suite. The gate jobs (`CI Success`,
`Run Tests`, `Build Web Apps`) accept a skip only when the selection says the
suite was not needed.

- **API (`ci-api.yml`).** `test-shard` is a matrix of nine jobs, each with its own
  Postgres service: `shard 1/8` to `8/8` and `fuzz`. Shards use
  `pytest --shard i/n` (`tests/conftest.py`, `tests/sharding.py`), which keeps
  whole files together and balances by measured seconds per file
  (`tests/shard_durations.json`; `node scripts/ci/refresh-shard-durations.mjs status` counts the files
  without a measurement, and `refresh` measures them again from recent merge queue runs). The
  Schemathesis suite (`tests/test_api_fuzz.py`, marked `fuzz`) is deselected by
  `addopts = "-m 'not fuzz'"` in `pyproject.toml`; the fuzz job passes `-m fuzz`
  and the shards pass `-m 'not fuzz'`. The migration smoke steps (database
  isolation contract, `alembic upgrade head`, CMS rollback) run in the fuzz job only, the lightest, so no slice waits on them.
  A pull request into dev that touches only API domain sources and tests runs just
  the affected tests (`scripts/ci/select-api-tests.mjs`: the changed domains, every
  domain that imports them, and the tests that import those, plus the flat guard
  tests) in one job (`shard 1/8 (selected)`), and the fuzz entry only when routes,
  schemas or migrations changed. The job matrix comes from the `api_matrix` output of
  `image-selection`; only the `pull_request` event narrows it, in the workflow itself,
  so the merge queue and pushes always run all nine legs. The coverage floor and
  endpoint ledger need the whole suite, so they skip on a narrowed pull request and run
  in the queue. `Run Tests` accepts that skip only for a `pull_request` event with
  selected targets and a successful `test-shard`; any other skip fails. Shared modules,
  `conftest`, migrations, non-API code or a `ci:full` label run the whole suite on the
  pull request too. A selection holding more than 2,000 test functions
  (`MAX_SELECTED_TESTS`) is too much for one job and also runs the whole suite,
  in the eight shards. Adding the `ci:full` label does not re-trigger CI, and a
  re-run does not see it either (it reuses the original event): push a commit
  afterwards, for example a merge of `dev`.
- **gaa-admin (`ci-web.yml`).** `gaa-admin-tests` runs
  `turbo run test --filter=@barrelsgd/web-gaa-admin -- --shard=i/3` for i = 1..3 (Vitest
  splits across its `node` and `dom` projects). The `tests` job runs every other
  package (`--filter='!@barrelsgd/web-gaa-admin'`).
- **Tests that read files outside their package.** A pull request into dev runs only
  the affected web suites. When a test reads such a file (another app's settings, an API
  source, a deploy file), list it under `tasks.test.inputs` in the package's `turbo.json`.
  Otherwise the suite is skipped and first fails in the merge queue (#4928).
  `scripts/ci/test-inputs.test.mjs` names any quoted path that is missing; a test that
  lists a folder needs its entry added by hand.
- **Required checks.** The names `Run Tests` (an aggregate job with id `test`),
  `TypeScript Tests`, `Build Web Apps` and `CI Success` are unchanged. `Run Tests`
  now only passes when all nine `test-shard` jobs and `coverage` pass, so
  `ci-success` and any branch-protection rule that names `Run Tests` keep
  resolving. The new per-shard names (`API Tests (shard 1/8)` ..., `API Tests (fuzz)`,
  `API Coverage Floor`, `gaa-admin Tests (shard i/3)`) are aggregated by those jobs and
  need not be added to branch protection; `build` lists `gaa-admin-tests` in its
  `needs`.
- **Locally.** Run the domain you changed. A run over several large domains, a `--shard`
  slice or the whole suite stops at the start (`tests/broad_run.py`), because CI runs
  the affected tests on the pull request and the whole suite in the merge queue; `BROAD_API_TESTS="<reason>"` allows it for work that must
  not be pushed yet (`docker compose exec` needs it as `-e`). To repeat a CI failure, run the failed file. The fuzz suite is skipped
  by default: run it with `pytest -m fuzz`, or run everything with
  `pnpm verify:changed --full`. `pnpm verify:backend -m fuzz` runs only fuzz.

## Local gates and workers

- `pnpm verify:changed` runs API tests with `pytest-xdist`. Workers default to
  CPUs minus two (minimum 1), and drop to two when the 1-minute load average
  exceeds the CPU count. Set `PYTEST_WORKERS=<n>` to override. The plan printed by
  `--dry-run` shows the count. If a shared local Postgres produces fixture
  `TimeoutError`s at high counts, lower `PYTEST_WORKERS`.
- The pre-push hook (`.husky/pre-push`) is light by default: GitHub CI runs the full
  lint, type check and tests on every pull request and is the gate that counts, so a
  push only runs `biome check` on the files its commits add or change
  (`scripts/verification/pre-push-scope.mjs --files`; an unreadable range lints
  nothing). This keeps pushes cheap on small machines (the full gates repeatedly
  exhausted memory on small development machines). `PRE_PUSH_FULL=1` restores the
  previous local gates: `check:ci` and `type-check` for the whole workspace (Turbo
  caches them) and tests only for the packages whose files changed in the pushed
  commits, with no dependants. A change to `pnpm-lock.yaml`, `pnpm-workspace.yaml`,
  `turbo.json` or the root `package.json`, or a range git cannot resolve, runs every
  package's tests in that mode. `PRE_PUSH_SCOPE="--affected"` (or any Turbo flags)
  scopes the three full steps by hand; `PRE_PUSH_SCOPE=""` is a full local run.
- gaa-admin pure-logic tests are `*.test.ts` and run in the fast `node` Vitest
  project; only tests that need a DOM are `*.test.tsx` (the `dom` project).

Raising a floor (floors only rise; lowering one needs a human review and a stated
reason, because `coverage-baseline.json` is a high-risk path in `risk-tier.mjs`):

1. Measure. API: the backend suite in CI or `scripts/verification/backend.sh` on a
   disposable Postgres. Web: `pnpm --filter <app> test:coverage`. Use the run's
   reported line and branch percentages.
2. Set the new value to the measured percentage rounded down to a whole number,
   and never below the current floor. Put it in `coverage-baseline.json` and in
   that app's `coverage.thresholds` (web only). The two places are not generated
   from each other, so change both together. `pnpm coverage:check -- --write`
   also raises the baseline, but it uses measured minus 0.5 and does not touch the
   vitest thresholds.
3. Run `pnpm coverage:check` and `pnpm test:guardrails`, then update the figures in
   quality-score.md.

Thresholds are only as honest as the measurement. The web figures on 2026-10-18
were measured on the default coverage scope of each app (files the suite loads),
except mbia and signal, which use `src/**` as configured. Keep the scope
unchanged when raising a floor; changing it moves the number. gaa-admin's floor
(`src/**`) was measured on 2026-12-22: 80.02 lines, 75.15 branches.

`cms`, `elections`, `docs`, `account` and `hr` have no coverage provider yet (`docs` has
Vitest and `node --test` suites but no coverage report); adding one is a separate change.

## Conditional tests: where each one runs (skip hygiene, #4340 to #4344)

A test that skips when a dependency is missing is not acceptance evidence. The rule:
the suite that owns the dependency fails when it is missing in CI (`CI` is set by
GitHub Actions) and skips only on a developer machine, with the issue number in the
reason. Run `pytest -rs` or Playwright's list reporter to see what skipped.

| Test | Skips when | Runs in CI | Missing in CI |
| --- | --- | --- | --- |
| API: `test_account_invite`, `test_mail_drain` (deploy compose file and Dockerfile), `wxproducts/test_synop_codes`, `wxproducts/test_forecast_pdf` (monorepo packages), `test_email_code` and `monitoring/test_client_errors` (Redis), `bookings/test_row_level_security` (superuser login), `iwxxm_support` (XSD schemas) | the API-only container lacks the file, service or role | `API Tests (shard i/8)` in `ci-api.yml`: full checkout, the Redis and Postgres (`app`, a superuser) services, the fetched IWXXM schemas | fails: `tests/dependency_policy.py` (`missing_dependency`) |
| API: `almanac/test_astro.py::test_sun_and_moon_match_usno_within_tolerance` | `tests/almanac/fixtures/usno_oneday_grenada.json` is missing | nowhere until the fixture is committed (#4340: the US Naval Observatory API refused every connection from both build machines on 19 Dec 2026) | still skips |
| Journeys: cap and GMS Admin specs, `*.setup.ts`, `tests/journeys/ops` (reason "Not the browser-journeys API") | the API on `E2E_API_URL` is not the journeys stack | `Browser journeys` in `e2e.yml`. A pull request runs only the `@smoke` journeys of the apps it touches (cap: `cap-desk-board`, `cap-forecaster-cycle` and all 12 pages of `desk-a11y`; GMS Admin: both setups, `eregister-wis2` and, since 23 Dec 2026, `page-walk`; none skipped in the run of 19 Dec 2026); the other cap and GMS Admin specs run when the workflow is dispatched by hand (all apps, no `@smoke` filter) | fails: `isJourneyStack` throws when the marker is absent and `CI` is set (`scripts/guardrails/e2e-kit.test.mjs`). `tests/journeys/ops` is not wired into `e2e.yml` yet |
| Staging: every signed-in spec in `tests/staging` (`STAGING_E2E_EMAIL`, `STAGING_E2E_PASSWORD`) | the account secrets are unset | `Staging journeys` in `staging-smoke.yml`, the release gate; it requires the secrets and sets `STAGING_REQUIRE_ACCOUNT=1` | fails (`requireAccount`) |
| Staging: the three admin console specs (`STAGING_ADMIN_EMAIL`, `STAGING_ADMIN_PASSWORD`) | the admin account secrets are unset | `Staging journeys` in `staging-smoke.yml` passes them; the run sets `STAGING_REQUIRE_ADMIN_ACCOUNT=1` whenever `STAGING_ADMIN_EMAIL` is set, so the specs run once the owner adds the secrets (#3535) | skips with a reason (named in the job summary, with an every-journey-skipped warning) while the secrets are unset; fails once they are set. The test account holds only the `console-auditor` role (read-only: `app.barrels-admin.access`, `user.read.all`, `audit.entries.read`); never `console-staff` or `console-admin`, which carry write keys. The account is staging-only, holds an authenticator (privileged console members need MFA), and its secrets live only in the `staging-e2e` environment |
| Staging: `a11y.spec.ts` for `admin` | the host redirects to Cloudflare Access and the journeys hold no service token for it | never (accepted exception: the other six maintained sites are checked) | skips; any other host behind Access fails |
| Staging: `printix-rehearsal.spec.ts` (`PRINTIX_REHEARSAL=1`, `PRINTIX_TOTP_FILE`) | a manual hardware rehearsal, never part of the release gate | never, by design | skips |
| CMS: `editorial.integration`, `newsletter-feed.integration`, `publication-log-rollback` (`CMS_TEST_DATABASE_URL`) | the plain `pnpm test` run has no database | the `storage` job of `ci-web.yml`, through `scripts/verification/storage.sh` (the rollback test gets its own `cms_scratch_` database) | the unit run skips; the storage job fails if a suite does not pass |
| Auth: `two-step.spec.ts` | no account in `E2E_ACCOUNTS` has a TOTP secret | the code step runs in the staging release gate (`STAGING_E2E_TOTP_SECRET`); the journeys stack has no two-step account | skips |
| GMS Admin: `aviation-warnings.signed-in.spec.ts` (`E2E_AVIATION_STATE_A`, `E2E_AVIATION_STATE_B`) | two staging forecaster sessions are not supplied | nowhere: a manual journey no workflow runs | skips |
| API: `cap/test_cap_transitions.py` | never: supersede and revert-to-draft are side effects of other actions and are excluded from the parametrization, with the tests that cover them named | `API Tests (shard i/8)` | not applicable |

**Skips and the release.** `scripts/ops/release-readiness.mjs` reads the
`Staging journeys` log of the commit and says NOT READY when any journey skipped,
whatever the reason, unless it is listed in
`scripts/ops/accepted-journey-skips.json` with an issue number and a `reviewBy`
date that has not passed. A quarantine tag anywhere in
`tests/staging` or `tests/kit` is NOT READY (`quarantine > <file>`) and cannot
be accepted, because the excluded journeys cannot be named. Only runs that leave
quarantined tests out list them (CI and the local target): a hand run against
staging runs them. A log whose listed skips do not match the
reporter's `journey counts` line is NOT READY, as is a run made before the
reporter printed that line. A deleted spec is not a skip: nothing here reports
it, so removing a journey is for review to catch. The list is read at the judged
commit, a `reviewBy` date lasts to the end of that day in Grenada and may be at
most 120 days ahead. It names every skipped journey, and the job summary
labels each missing-account skip as accepted or not. Adding or extending an entry
is owner-merge. The list (#4343, review by 2027-01-31) holds the admin console
journeys, which skip when their sign-in secrets are not set, and the Scanner
rehearsal, which is run by hand.

**Parked products warn (#1634).** The staging journeys of the specs in
`scripts/ops/parked-journeys.json` run on every smoke but do not stop a release.
When they are all that failed, `safe-list-reporter.ts` passes the run and names
each one "warning, parked product" in the log and the job summary, and
`release-readiness.mjs` lists them as `WARN`. Only the parked products listed
here may be parked: Bookings, Events, Scanner (`printix`), Games,
Salesbus and Shop Keeper. A list with a parse error, no reason, an unknown spec
or any other name parks nothing. Each entry names an issue and a review date.
Release readiness warns when the review date is invalid, has passed in Grenada
or is more than 120 days away, even when the journey passes. The entry stays
parked. Any run-level error still fails the run, and skips are judged as above. The
local target parks nothing. Adding an entry is owner-merge.

## Current gaps and follow-up

Work that remains:

- Map every FastAPI operation, including hidden routes, to behavior and permission
  evidence; review documented unfinished workflows with domain owners.
- Add representative browser workflows across the apps (the auth suite now signs
  in as the seeded first superuser and asserts the signed-in page; a booking with
  a deposit, its emailed code and Stripe checkout has no browser test).
- Review custom theme persistence, email rendering and shared UI behavior; retain
  useful GMS/UI tests already owned by consuming apps.
- Explicitly assign operational acceptance and CI coverage to SURFACE, wis2box,
  geonetcast, notebooks and standalone data tools.
- Verify live GitHub environment settings, DigitalOcean runtime configuration,
  backup restore readiness and monitoring separately from source review.

No statement in this document certifies every feature or production environment.

## Error monitoring and analytics

Sentry SDK configuration exists in every Next.js app in `apps/web` except the static
`babydoll` and `commit` sites, and in FastAPI and the ARQ worker.
FastAPI/worker initialization is conditional on a DSN and a non-local environment.
Browser/server/edge web configuration and build-time source-map upload are separate
checks. Verify actual event receipt and usable stack traces per environment; SDK
files, credentials and a successful upload do not establish delivery from every
runtime. Operational tools need their own coverage review.

The shared `PostHogProvider` is mounted in auth, docs, elections, events, gaa-admin,
gms, mbia and signal. The catalogue holds no PostHog mapping; a site gets its key from
its server at run time (#2637) and sends only where one is set
([security](security.md#implemented-controls)). Auth mounts it without `app`, so it
sends nothing. Autocapture and session recording are deliberately disabled, and only an
accepted, signed-in account gets a person profile. Extending
analytics requires an explicit measurement purpose and review of the event data.

The integration diagnostic in `scripts/integrations/check.mjs` distinguishes
credential presence from verified provider read access. Neither proves event
ingestion. Its tests run with verification tooling locally and in web CI, without
live provider credentials. Live verification should establish receipt of an
approved synthetic event without introducing real user data.

## Commands and references

- [Managed verification commands](../scripts/verification/README.md)
- [API development](api/development.md) and [backend test conventions](../apps/api/fastapi/TESTING.md)
- [Web development](web/development.md)
- [Release promotion](operations/release-runbook.md)
- [Vendored applications](../VENDORED.md)
- [FastAPI async tests](https://fastapi.tiangolo.com/advanced/async-tests/)
- [pytest fixtures](https://docs.pytest.org/en/stable/how-to/fixtures.html)
- [Next.js testing](https://nextjs.org/docs/app/guides/testing)
- [Testing Library principles](https://testing-library.com/docs/guiding-principles/)
- [Vitest network mocking](https://vitest.dev/guide/mocking/requests)
- [Playwright best practices](https://playwright.dev/docs/best-practices)

## Staging journeys, locally

The `tests/staging/` specs also run before merge against the locally built journeys stack (#4367): `STAGING_TARGET=local pnpm exec playwright test -c tests/staging/playwright.config.ts`, after `bash scripts/verification/e2e-api.sh prepare` and serving the apps of `e2e.yml`. The `local` project uses loopback origins (`host()` maps each app to its port in `docs/ports.md`), no basic auth, no Cloudflare Access headers and no authenticator code, signs in as the seeded superuser, and checks the journeys-stack marker instead of the deployed release. Specs written for a real edge or an app the stack does not build carry `@staging-only` with a one-line reason; the local project skips them, and `scripts/testing/check-browser-tests.mjs` caps their count so it can only shrink (`scripts/guardrails/staging-only-cap.test.mjs`, in `test:guardrails`, checks the count against the committed cap; the merge-base ratchet runs only when someone runs `node scripts/testing/check-browser-tests.mjs`, as no workflow calls it yet). Name hosts with `appUrl`, `isOnApp` and `onApp` from `staging.ts`, never a hostname regex. `scripts/guardrails/staging-spec-list.test.mjs` (in `test:guardrails`) lists both targets so a spec that does not load fails in review. `bash scripts/testing/staging-local.sh [playwright arguments]` does the whole run (disposable Postgres, Redis and Mailpit on free ports, the API, production builds and servers of auth, account, gms, gaa-admin, cap, bookings and games, with a single sign-on secret for each app that signs people in) and removes what it started; run it through `heavy`, on a machine with the memory for six Next.js builds. The issued-products feed is `@staging-only` until the journeys stack creates the weather database (the cap rose from 19 to 20 for it; drop the tag and lower the cap by one then). The Workers request body check (`workers-body-limit.spec.ts`, #2351) is `@staging-only` for good: the cap lives in each app's Workers entry, which the journeys stack does not run (the cap rose from 20 to 21 for it). It checks whichever Worker version is live: the Workers deploy runs beside the staging pipeline, so the journey asks for the 413 every 30 s for two minutes, and a green run does not prove the live Worker is the commit under test. Unset, `STAGING_TARGET` changes nothing for the real staging run.

On a pull request into dev the "Browser journeys" workflow (`.github/workflows/e2e.yml`) also has a report-only job, "Staging journeys (local stack)", that runs `bash scripts/testing/staging-local.sh`, so a change that no longer fits a staging journey is seen before the merge and not on staging. It starts when the diff touches `tests/staging`, `tests/kit`, the script, one of auth, account, gms, gaa-admin, cap, bookings or games, the API or a shared package they use, or a file the stack runs (migrations, the `seed_e2e_*` scripts, the worker; read from `scripts/verification/e2e-api.sh` and the API's `prestart.sh`), and never for documentation alone (`scripts/ci/select-staging-journeys.mjs`; an error in the selection starts it, and so does a path the image selection does not know, such as `apps/web/hr`, `apps/web/ops` or another workflow file). The job only reports and does not hold up a merge: it ends green whatever the journeys do (only a checkout that fails turns it red), so that it does not count as a failed check: the first line of its summary says PASSED, FAILED or DID NOT RUN, its summary also names the journeys that were skipped, and a warning annotation names those that failed (`scripts/ci/staging-local-result.mjs`). After ten runs in a row that were right, a pass that was truly fine or a failure that was a real fault, the green-in-any-case wrapper (`continue-on-error` on the steps) is removed and a failing journey fails the check. It is not a required check. The local script builds and starts the CAP desk in Exercise mode and runs `cap-warning-cycle.signed-in.spec.ts` against the disposable stack. Run just that journey with `heavy bash scripts/testing/staging-local.sh cap-warning-cycle.signed-in.spec.ts`. A manual local Playwright run skips it unless the stack signals that new warnings start as Exercise. The config excludes the `@staging-only` journeys.

## Flaky tests

A test that fails at random blocks every agent's merge and invites re-run
loops. Do not re-run until it passes. Instead:

1. File an issue with the test's name, the run link and what you saw.
2. Add one line to `apps/api/fastapi/tests/quarantine.txt`:
   `tests/<path>.py::<test name> #<issue number>`.
3. Fix the cause in its own PR and remove the line there.

A quarantined test still runs and is reported, but its failure no longer fails
the run. `tests/test_quarantine.py` refuses an entry without an issue number
and a list longer than 10, so quarantine cannot become a place to park
failures. A test that fails every time is a bug, not a flaky test: fix it.

### Browser journeys (ADR-0081 step 7)

- **Retries.** In CI every Playwright config retries a failing test twice and
  records a trace on the first retry (`retries: 2`, `trace: "on-first-retry"`),
  except the staging suite (`tests/staging`): it sends the Cloudflare Access
  service token on every request and Playwright traces record request headers,
  so it sets `trace: "off"` (screenshots hold pixels only and stay).
  Locally there are no retries. Every CI config also sets
  `failOnFlakyTests: true`, so a test that passes only after a retry
  (**flaky**) fails the run: the retry still gives the trace, but an
  intermittent failure of a security journey cannot pass unseen. File an issue
  for it, as above.
- **Flaky report.** `node scripts/testing/flaky-report.mjs <report.json>`
  reads a Playwright JSON report (`--reporter=json`) and lists the tests that
  passed only after a retry, one `file > title [project]` line each (exit 0;
  `--fail` exits 1 when there are any). File one `flaky` issue per test. A CI
  step that does this automatically is tracked separately.
- **Quarantine tag.** Tag the test `{ tag: "@quarantine-issue-<number>-until-<YYYY-MM-DD>" }`
  (alongside its `@journey-` tag). The date is at most 14 days from the day you
  add it. A bare `@quarantine` is malformed. Unlike the pytest quarantine above
  (the test still runs and is reported, only its failure is tolerated), a
  quarantined browser test does **not run in CI at all** (`grepInvert` in each
  config), so its signal is lost until it is fixed; run it by hand to fix it.
- **Expiry.** `check-browser-tests.mjs` reads every source file in the e2e
  folders, `tests/staging` and `scripts/ci/ui-smoke` (not only specs), and any
  `@quarantine` text that is not the full dated tag fails; the configs'
  `grepInvert` is anchored to that same full form. It also fails a tag whose
  date moved later than on the merge-base with `origin/dev` (no renewing).
  It fails a malformed tag, one without an
  issue number, one dated more than 14 days ahead, and any tag whose date has
  passed. This guard is the backstop that stops a skipped test from being
  forgotten: fix the test and remove the tag, or delete the test, before the
  date. The guard cannot be baselined to hide an expired tag (the baseline may
  only shrink). Dates compare in UTC, so in Grenada (UTC-4) a tag expires at
  8 pm local time on the evening before its date.
- **Required check.** The browser journeys become a required pull request
  check after 2 consecutive green weeks on `dev` (no failed run that was not a
  real regression, no test flaky in the report). The owner adds the check to the
  branch ruleset; until then it is advisory. Nothing in the repository flips
  this by itself.
