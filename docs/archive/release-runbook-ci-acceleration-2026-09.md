# Release runbook: CI acceleration rollout acceptance (September 2026)

> Archived 2026-12-11: September 2026 rollout evidence and dated verification logs, moved out of the release runbook; current source: [release runbook](../operations/release-runbook.md).

**Status:** Historical record  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-11

Phase 1 must pass a real staging deployment before runtime configuration or
manifest promotion changes release behaviour. Local regression tests do not
satisfy that gate. Confirm the run belongs to the reviewed commit, all required
checks pass, migrations and runtime permissions succeed, and external readiness
and page-content smoke checks pass (including the auth form at `/`).

Retain the workflow run URL, commit, runner type, image set, BuildKit build
records and timestamped logs for comparable cold-cache and warm-cache runs.
Record these measurements separately; parallel job durations must not be added
together as end-to-end elapsed time:

| Measurement | Evidence |
| --- | --- |
| Build | BuildKit compilation vertices, excluding image export; record cache hits per image |
| Export | Docker load/export and registry push vertices in BuildKit records |
| Queue | Workflow/job timestamps and runner/environment approval waiting time, separately from execution |
| Migration | Timestamped log interval for `prestart` and `cms-migrate` |
| Startup | Timestamped interval from application start to Compose readiness |
| Functional verification | External readiness and page-content smoke interval |
| Feedback and deployment | Commit-to-required-check completion and trigger-to-successful-deployment elapsed times |

The first successful staging run and its timing evidence are recorded below.
A comparable cold-cache/warm-cache pair is still required before claiming
performance improvement or consistent ten-minute feedback.
Portable runtime configuration, verified release manifests, authenticated
synthetic-account tests, vulnerability baseline review/enforcement, and retained
manifest rollback remain later work. At that acceptance point, vulnerability scans still reported
findings without blocking publication; they do not yet enforce the planned
high/critical policy.


## Phase 1 staging evidence — 7 September 2026

[Staging run 34163246536](https://github.com/barrels-grenada/grenmet/actions/runs/34163246536)
completed successfully for merge commit
`20702e69f5522f6f07ac096da967423938af1bf5`, promoted by
[PR #236](https://github.com/barrels-grenada/grenmet/pull/236).
The run started at 21:28:09 UTC and completed at 21:42:44 UTC.
Image builds used GitHub-hosted Ubuntu runners and `linux/amd64`; deployment
used the self-hosted `grenmet-staging-01` runner.

All code checks, core storage integration, twelve image verification/publishing
jobs, reference validation, and core deployment succeeded. The image set was
FastAPI, auth, gaa-admin, docs, gms, signal, mbia, events, CMS, Hono, and the
separate gaa-admin/CMS migration targets. Weather delivery was disabled and its
publication/deployment jobs were skipped. Duplicate image checks in reusable
CI were intentionally omitted because publishing jobs performed verification.

The [core deployment log](https://github.com/barrels-grenada/grenmet/actions/runs/34163246536/job/101870299875)
records successful API migrations, all four admin-domain migration/baseline
checks, CMS migration completion, and verified FastAPI runtime login/schema
access. Application startup followed those gates. At 21:42:39.859 UTC it reports
`External functional smoke passed`.
That script checks CMS public content, API/admin/CMS readiness, the auth form
at `/`, and `<main` content on docs/weather/signal/mbia/events, rejecting HTTP
and streamed rendering errors. A separate read-only rerun from the agent
workspace also passed. This establishes the automated core staging deployment
acceptance gate; it does not establish authenticated user-flow or rollback
acceptance.

### Deployment timings

These are elapsed wall times from job metadata and timestamped phase markers,
rounded to the nearest tenth where useful. They are not CPU time.

| Interval | Duration | Measurement boundary |
| --- | --- | --- |
| Pipeline | 14m35s | Workflow creation to completion |
| Web aggregate feedback | 1m37s | Workflow creation to web aggregate success |
| API aggregate feedback | 5m45s | Workflow creation to API aggregate success |
| Initial scheduling | About 3s | Workflow creation to first jobs starting; not an isolated runner-queue measurement |
| Deploy scheduling | About 2s | Reference-validation job completion to deploy job start; approval wait cannot be separated from this metadata |
| Core deployment job | 8m02s | 21:34:41–21:42:43 UTC |
| Image resolution, pull and label validation | 4m26.4s | Resolve/pull marker to database provisioning marker |
| Database provisioning | 2.2s | Provisioning marker to migration marker |
| Migrations and catalogue initialization | 1m05.3s | Migration marker to runtime-permission marker |
| API prestart | About 19.8s | Migration marker to CMS migration marker; includes invocation overhead |
| Admin migrations/baselines | About 22.0s | Included in the FastAPI prestart interval; catalogue seeds run in the same container |
| CMS migration | About 23.5s | cms-migrate creation to runtime-permission marker; includes invocation overhead |
| Runtime permissions | 2.2s | Permission marker to application-start marker |
| Application startup/readiness | 2m09.6s | Application-start marker to external smoke marker |
| External functional verification | 5.8s | External smoke marker to success message |

The API test job finished at 21:33:49, after the last image job at 21:33:27;
code checks therefore remained on the pre-deployment critical path in this run.
The feedback figures use workflow creation, not commit creation, and do not
establish a general commit-to-feedback guarantee.

### Build and export timings

Values below are BuildKit vertex durations in seconds, not full action durations.
Compilation excludes dependency installation and image assembly. Export vertices
can overlap, so **do not sum the columns** to reconstruct elapsed time.

| Image | Application build | Docker export/load | Registry export/push | GHA cache export |
| --- | --- | --- | --- | --- |
| FastAPI | N/A; uv install vertices 4.0 + 1.3 | 18.0 | 8.9 | 62.9 |
| auth | 30.5 | 4.3 | 3.8 | 82.1 |
| gaa-admin | 35.8 | 5.8 | 5.0 | 96.2 |
| docs | 36.3 | 4.3 | 5.4 | 127.7 |
| gms | 31.4 | 4.7 | 4.0 | 86.0 |
| signal | 22.6 | 3.9 | 3.8 | 79.1 |
| mbia | 23.7 | 4.3 | 3.9 | 79.8 |
| events | 16.5 | 4.0 | 3.9 | 84.8 |
| CMS | 29.8 | 6.1 | 4.8 | 121.8 |
| Hono | 0.4 | 2.7 | 2.9 | 82.2 |
| gaa-admin migration | No application compilation | 44.6 | 6.0 | 100.9 |
| CMS migration | No application compilation | 42.8 | 6.6 | 159.3 |

All nine web/Hono application-build vertices were `CACHED` during publishing;
FastAPI's two uv installation vertices were also `CACHED`. This confirms reuse
within each build/test/publish job. It does not prove cross-environment image
reuse or a fully warm run. Initial application compilation still executed.

GitHub lists 24 unexpired `.dockerbuild` artifacts for this run, one per
verification/publishing build. Download the run logs and artifacts from the
linked run before retention expires. The investigation retained job metadata,
13 job logs, all 24 raw build artifacts and extracted vertices locally under
`/tmp/grenmet-staging-34163246536`; temporary workspace storage is not a durable
release archive. GitHub CLI's automatic artifact extraction reported an invalid
ZIP; separate raw downloads succeeded and matched the listed byte sizes. Measurements above
come from job logs, not decoded build records.

### Remaining evidence and next investigation

- Obtain comparable cold-cache and warm-cache runs with the same source, runner
  class, image set and configuration. This run alone proves no speedup ratio.
- Measure true runner queue and environment approval time separately if either
  becomes material; current metadata only provides scheduling bounds.
- Investigate cache-export cost and staging image-pull time before buying more
  compute. They are measured costs here, not yet proven reducible overhead.
- Complete dedicated synthetic-account flows and a schema-compatible rollback
  exercise. Neither is established by public smoke checks.
- Keep vulnerability baseline review/enforcement and Phase 2 runtime portability
  as explicit outstanding work. Passing report-only scans is not security-policy
  acceptance, and production has not been used as a test target.


### Follow-up: worker probes and migration extraction

Operator diagnostics on `grenmet-staging-01` after the successful run showed
1.9 GiB RAM, 637 MiB available, 535 MiB swap used, and root storage 43% used.
Swap occupancy alone does not establish active swapping or explain deployment
latency. Container block-I/O totals are cumulative, not instantaneous throughput.
Five healthy worker probes took 9.7–11.7 seconds each; API probes took
0.08–0.21 seconds. These were steady-state probes around 21:55–21:58 UTC,
not startup measurements.

The worker settings module loaded CAP publishing and database dependencies for
every `arq --check` invocation. Task imports now happen inside the task functions,
with an `on_startup` hook warming and validating them once in the real worker.
The existing host-specific Redis heartbeat, expiry behavior, intervals and CLI
remain intact. This uses arq's documented
[startup hook and health-check mechanisms](https://arq-docs.helpmanual.io/).
Regression tests exercise the actual CLI with present/missing heartbeat values,
and startup with available/missing task dependencies, in fresh Python processes.

Five fresh-process settings imports on the same local workspace had a median
of 1.851 seconds before and 0.320 seconds after the change (about 83% lower).
This measures imports only, not Redis round trips or staging deployment time.
Recheck the deployed worker's health logs after promotion before claiming a
staging speedup. Local database integration tests could not bootstrap because
the available role lacks CREATE DATABASE; the full CI database suite remains
required. Local Docker daemon access was denied, so real container acceptance
also remains required in CI/staging.

The CMS migration dependency layer finished downloading at 21:36:20.829 UTC
and completed extraction at 21:39:11.670 UTC: approximately 171 seconds of
extraction, inside the measured image-pull interval. Registry metadata reports
162,048,837 compressed bytes for that layer. Review migration-only dependency
requirements and measure storage/CPU/memory pressure during deployment before
changing image contents or purchasing compute.

The API suite passed 302 tests in 283.30 seconds in the recorded CI run. CI now
prints its slowest 20 setup/call/teardown durations using
[pytest's duration reporting](https://docs.pytest.org/en/stable/how-to/usage.html#profiling-test-execution-duration).
Keep database isolation intact when considering parallel execution.

Keep BuildKit cache `mode=max` until a comparison proves a better choice:
[Docker documents](https://docs.docker.com/build/cache/backends/) that `min`
exports final-image layers, while `max` also retains intermediate stages.
Changing the mode solely to shorten export risks losing expensive builder cache.

For the next staging deployment, capture `vmstat 1 60` and, if already installed,
`iostat -xz 1 60` during image extraction and startup. Ignore the initial
since-boot sample; correlate subsequent swap-in/out, I/O wait, CPU steal and disk
latency with workflow timestamps. These read-only measurements help distinguish
resource contention from image size and file-count overhead.


### Follow-up: reduce admin migration dependencies

Staging run [34165847203](https://github.com/barrels-grenada/grenmet/actions/runs/34165847203)
passed all 306 API tests, migrations, readiness and external functional checks.
Elapsed pipeline time was 13m32s versus 14m35s for the preceding run; image
pull/validation was 3m49s versus 4m26s. This is not a controlled cache comparison.
The operator's five post-deployment worker probes took 2.28–5.04 seconds, median
4.33 seconds, versus the earlier 9.71–11.74 seconds, median 10.26 seconds.
That establishes a lower observed median probe time, not sole causation for the
pipeline improvement.

Admin migrations previously deployed the full web application's production
The FastAPI service now owns GAA domain migrations and seeds. Web images no longer package or execute the deleted admin-migrations workspace; deployment migration steps run through the FastAPI migration service.
source-only changes can reuse the packaged dependency layer.

Local `pnpm deploy --legacy --prod` measurements for the original and minimal
packages (same workspace, Linux host, September 7) were:

| Dependency footprint | Web application graph | Migration graph |
| --- | --- | --- |
| Installed packages reported by pnpm | 331 | 15 |
| Regular files, excluding symlinks | 61,239 | 2,807 |
| Sum of regular-file bytes | 624,081,624 | 10,894,860 |

This is about 98.3% fewer dependency bytes. These are unpacked local package
measurements, not compressed Alpine image sizes or measured deployment savings.
The standalone minimal package passed all eleven migration-runtime tests,
including every entrypoint and all four SQL journals. Removing a SQL directory
from a temporary fixture made the check fail. CI now runs the same checks in
the exact migration image with networking disabled before publishing.

This follows [pnpm's portable deploy packaging](https://pnpm.io/cli/deploy) and
[Docker's guidance to omit unnecessary runtime packages](https://docs.docker.com/build/building/best-practices/).
The CMS migration image remains a separate investigation: its Payload runtime
has different dependency requirements. Local Docker daemon access is still
denied, so image verification and actual migration execution must pass CI and
staging before accepting this change. Compare image size, pull/extraction time
and migration success on the next staging run; retain the previous image for
schema-compatible rollback.


### Verified admin packaging and next CMS reduction

Staging run [34168206336](https://github.com/barrels-grenada/grenmet/actions/runs/34168206336)
passed the admin image's eleven runtime checks, core storage integration,
actual migrations, readiness and external smoke checks. For linux/amd64, registry
manifest layer sizes totalled 211,584,675 bytes before and 61,929,795 bytes after.
The admin dependency layer fell from 151,116,751 to 1,461,355 compressed bytes.
Observed extraction for that layer fell from about 142 seconds to 5.3 seconds;
admin image pull elapsed time fell from 3m40s to 47s. Concurrent image pulls and
cache conditions prevent treating these timings as a controlled benchmark.

The verified admin image index digest is
`sha256:105bdcc940301f78a76ea1dd9cd4f4a7cc3563f5d3be5e31f8ed76ccda3cc09e`.
Total staging pipeline elapsed time increased from 13m32s to 14m22s, while the
deployment job decreased from 7m03s to 6m47s. Pre-deployment work therefore offset
the delivery improvement. CMS remained the last image pull at about 3m15s.

The CMS migration image now uses `packages/cms-migrations`, which retains the
canonical app config and its runtime imports while excluding Next.js UI
packages. Local isolated deployment measurements on September 8 were:

| Dependency footprint | Web application graph | Migration graph |
| --- | --- | --- |
| Installed packages reported by pnpm | 388 | 142 |
| Regular files excluding symlinks | 49,086 | 23,761 |
| Sum of regular-file bytes | 686,071,650 | 204,255,586 |

This is approximately 70% fewer unpacked dependency bytes. It does not establish
compressed image size or staging delivery savings. The reduced runtime loaded
the canonical config and migration modules using Payload's CLI, including with
the email adapter configured. Missing shared tsconfig and missing migration
assets must fail verification. The image smoke gate exercises this path with
networking disabled and test-only configuration; actual migrations remain behind
the database integration and staging gates.

This uses [pnpm's supported portable packaging](https://pnpm.io/cli/deploy),
[Docker's test-before-push pattern](https://docs.docker.com/build/ci/github-actions/test-before-push/)
and [Payload's standard migration flow](https://payloadcms.com/docs/database/migrations).
The `--legacy` deploy flag is pnpm's documented compatibility option for the
repository's non-injected workspace dependencies, not a separate package manager
or an unlocked install. No production credentials or environment files are used
for image verification. Existing pinned base images, non-root runtime users,
migration locks, schema-push refusal and deployment approvals remain required.

This packaging work does not complete the security or release-promotion plan:
reviewed vulnerability enforcement, runtime environment portability, attested
release manifests, authenticated staging flows and a schema-compatible rollback
exercise remain explicit acceptance items. Confirm the CMS image build, actual
migrations and end-to-end staging checks before the next release behavior change.


### Vulnerability enforcement candidate

The next candidate adds a shared pre-publish image policy gate. See
[the security baseline](../security.md#image-vulnerability-policy) for coverage,
exception requirements and the reviewed findings. It intentionally starts with
no exceptions. The September 8 staging baseline contains fixable high/critical
findings, so remediation is required before a passing promotion. This source
change is not evidence of completed security acceptance. Preserve production
approval and all existing migration and readiness checks while resolving it.


## Next architecture phases

Advance each release-behavior change only after its predecessor passes staging.

| Order | Scope | Acceptance |
| --- | --- | --- |
| 1A | [Legacy service retirement](../deployment.md#legacy-service-retirement): inspect ownership, traffic, mounts and recovery images; stop only reviewed containers | Current routes remain healthy; retired routers disappear; volumes preserved; repeat inventory |
| 1B | Fix the reviewed vulnerability baseline and scan exact runtime/migration images | Fixable HIGH/CRITICAL policy passes; exceptions explicitly owned and limited to 14 days; real migrations pass |
| 2 | Consolidate service inventory and gate all required enabled images, including weather | Missing selection, unexpected skips, failed scans/builds and cancellations block deployment; six required check names preserved |
| 3 | Narrow Docker build inputs and separate builder tools from runtimes | Shared dependencies invalidate correctly; unrelated changes reuse compilation; real container checks and cache measurements pass |
| 4 | Typed runtime public configuration and shared browser loader | Same image digest works with two isolated environment configurations; no secrets or configuration leakage; SSR preserved |
| 5 | Complete release manifests, fingerprints, staging evidence and attestations | Production verifies matching Git tree and fresh security results, then promotes identical digests without compilation |
| 6 | Authenticated synthetic staging tests, retained-manifest rollback and timing comparison | Schema-compatible rollback succeeds; comparable cold/warm runs separate queue, compile, export, pull, migration, startup and external checks |

Current service inventory implementation is read-only and does not change the
deployment sequence. Production interruption tolerance remains an open decision
before choosing overlapping old/new containers. No host resource increase is
assumed. Initial feedback targets ten minutes; report deployment duration
separately and do not treat different commits/cache conditions as a controlled
benchmark.


## Security remediation checkpoint — September 8, 2026

The pending candidate removes package-manager tooling from final Node runtime
and migration stages and adds a fail-closed filesystem check to the shared image
smoke command. The shared Python lockfile updates only cryptography to 50.0.1
and PyOpenSSL to 26.4.0. Isolated CAP signing tests (2) and scraper tests (38)
passed. See [security remediation evidence](security-image-baseline-2026-09.md#cryptography-remediation-candidate).

Real image build/scan acceptance is pending; FastAPI/Starlette and CMS embedded
tool vulnerabilities are still unresolved. Keep the security policy enforced;
this checkpoint is not approval to promote a passing release. The legacy staging
containers are stopped with restart disabled, with removal deferred through the
next successful staging deployment.


## Hono runtime image verification — September 8, 2026

The operator built the Hono `runner` target on the development workstation and
ran the shared image smoke command successfully. The final image passed the
package-manager absence check, reported Node v24.18.0, and served `/health` with
HTTP 200 and `status: ok`. Image config ID:
`sha256:480d7e41b9be925c41d083fbe02b2ae4a388d0aabfd291ee917dbc8975cb7a8f`.
The exported image index was
`sha256:6dd74b65f8e556e80c3f7b9046d3f2635825836faf85091d1ba11dd6fad83d84`.

| Observed step | Duration / size |
| --- | --- |
| Entire local build | 273.8 seconds |
| Context transfer | 22.4 seconds / 261.09 MB |
| Workspace dependency installation | 126.3 seconds |
| Source copy | 30.6 seconds |
| Hono build command | 20.9 seconds |
| Production dependency packaging | 7.0 seconds |
| Image export | 6.3 seconds |

Steps overlap; do not sum them as elapsed time. This is one local build, not a
controlled warm/cold comparison or CI benchmark. Broad workspace installation
and context transfer remain measured optimization targets. The operator's Trivy
0.70.0 archive scan with a fresh database passed the repository policy with
`reported: 0`, `blocked: []`, `excepted: []`. Other images remain pending.

## CMS migration security verification — September 8, 2026

The initial workstation build passed the offline Payload configuration, adapter
and migration-module smoke check. It took 549.7 seconds: dependency installation
123.3s, API-client compilation 54.0s, production packaging 142.3s, node_modules
copy 33.0s and export 64.4s (including 35.3s unpacking). Steps overlap. The
690.39 kB context transfer was incremental, not evidence of a pruned build context.
Image config ID: `sha256:119e24468fcd95b2099b9c9e99d83f1ae00e363fea7cee82883b57fcefb892ac`.

Its Trivy 0.70.0 scan reported 133 findings and failed policy with no exceptions.
Blocking findings came from two esbuild binaries (0.18.20 and 0.25.12) and the
native TypeScript 7.0.2 compiler. The follow-up dependency candidate replaces
Drizzle's esbuild dependencies with 0.28.2 and supplies JavaScript TypeScript
6.0.3 only to the migration package. Isolated production packaging excludes all
three flagged binaries and passes the extended offline smoke check, including
compiler transpilation and an unchanged-schema Drizzle migration diff. A rebuilt
image scan and real database migration tests are still required.


## CMS follow-up acceptance — September 8, 2026

Operator rebuild: 376.3 seconds total, dependency installation 137.5s, API-client
build 25.3s, production packaging 106.8s, node_modules copy 20.4s and export
38.3s. Caches differ from the previous run, so this is not a controlled speedup.
Extended offline migration smoke passed. Trivy policy then reported one MEDIUM
Payload finding, zero blockers and zero exceptions. See [security review](security-image-baseline-2026-09.md#september-8-verification-update).
Database migration execution still requires CI/staging acceptance.

The [dependency audit](../archive/dependency-audit-2026-09-08.md) tracks remaining Python,
JavaScript and uv image/CI alignment work. Live OAuth is not configured fully;
synthetic OAuth unit tests do not establish provider integration acceptance.


## API framework host regression — September 8, 2026

MARCUS100 ran `uv run --frozen --package fast-back pytest -x -q` with localhost
PostgreSQL/Redis and the test database bootstrap: 306 passed, 68 warnings in
297.14 seconds. FastAPI 0.141.1 / Starlette 1.6.0 host regression acceptance is
complete. Production image smoke/scan and CI/staging deployment remain pending.
