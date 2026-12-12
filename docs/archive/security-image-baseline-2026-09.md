# Image vulnerability baseline review (September 2026)

> Archived 2026-12-11: September 2026 baseline review and remediation record, overtaken by later upgrades and the daily registry scan; current source: [security.md](../security.md#image-vulnerability-policy).

**Status:** Archived  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-11

These sections were moved out of the security baseline unchanged. Versions,
counts and "pending" steps describe September 2026, not the current images.

## Initial baseline review — September 8, 2026

GitHub's open staging alerts were filtered to commit
`979522b4e18eb8dba5b355a03d830b4d7098c677`, excluding stale commit results.
There were 142 high/critical alert instances, of which 71 reported a fix. These
are alert instances, not unique CVEs or an exhaustive fresh scan of every image.
Weather was disabled in that staging run and needs its own image evidence.

| Source of fixable findings | Reviewed installed baseline | Next remediation |
| --- | --- | --- |
| API Python libraries | Starlette 0.46.2; cryptography 49.0.0 | Review compatible FastAPI/Starlette upgrade and cryptography 50.0.0; run auth/API and database regressions |
| Node base image's bundled npm | tar 7.5.15, undici 6.26.0, pacote 21.5.0, ip-address 10.2.0, brace-expansion 5.0.6 | Refresh pinned base or remove unnecessary runtime package-manager tooling, then scan the exact image |
| CMS migration tool binaries | esbuild with Go 1.20.7 and 1.23.12; TypeScript with Go 1.26.4 and x/text 0.38.0 | Review upstream compatible tool upgrades or removal of unnecessary runtime tools; retain actual Payload CLI/migration checks |

The initial gate candidate will reject this baseline. **Do not promote it as a
green release until remediation or explicitly reviewed exceptions produce a
passing image scan and staging run.** Go stdlib fixed versions describe the
compiler used to rebuild affected binaries; installing another Go runtime does
not fix those embedded binaries. Do not blanket-ignore findings based only on
an assumed lack of reachability.

## Node runtime remediation candidate

The nine Node Dockerfiles now separate `build-base` from `runtime-base`.
Builders retain Corepack/pnpm for frozen installs and compilation. Final web
and migration stages remove bundled npm, Corepack and Yarn, including
executables and their global installation directories. Application dependencies
remain intact; the audited runtime and migration entrypoints invoke Node directly.

The shared image smoke script first checks the exact final Node filesystem for
package-manager commands and installation directories, with networking disabled.
A failed tooling check blocks application startup tests and migration checks;
existing functional smoke and vulnerability scans remain required. This removes
the bundled-npm finding source rather than suppressing its scan results.

This candidate is not proof of a clean vulnerability baseline. Exact image
builds/scans and staging acceptance are pending. The framework upgrade and CMS compiler remediation are tracked below;
full API database regressions and remaining image scans are required. No vulnerability exceptions were added.

## CMS migration compiler remediation candidate

The operator's first rebuilt CMS migration image passed offline smoke but failed
vulnerability policy (133 reported findings; no exceptions). Blocking entries
identify esbuild 0.18.20, esbuild 0.25.12 and native TypeScript 7.0.2 binaries.
Scoped overrides replace esbuild under Drizzle Kit 0.31.7 (a Payload CMS dependency) and
@esbuild-kit/core-utils 3.3.2 with 0.28.2. A named migration catalog supplies
TypeScript 6.0.3, preserving the JavaScript compiler API used by Payload tooling;
the application build/type-check catalog stays on TypeScript 7.

The isolated production dependency package contains only esbuild 0.28.2 and
TypeScript 6.0.3. Payload's CLI successfully loads the real configuration and
migration modules, transpiles TypeScript and generates an empty migration diff
for an unchanged schema. This is compatibility evidence, not a clean-image scan
or a database migration. Rebuild, rescan and run CI/staging database gates before
acceptance. No exceptions or scanner exclusions were added.

## Cryptography remediation candidate

A targeted uv resolution updated only cryptography 49.0.0 to 50.0.1 and
PyOpenSSL 26.3.0 to 26.4.0 in the shared lockfile. PyOpenSSL is used by the
weather scraper; CAP XML signing uses cryptography through SignXML.
Cryptography 50 includes the upstream fix for CVE-2026-69247, and 50.0.1
refreshes bundled OpenSSL in its wheels. See the
[upstream changelog](https://cryptography.io/en/latest/changelog/).

The two existing CAP signing tests passed against the updated environment,
including a real certificate/signature round trip. They ran with `--noconftest`
to avoid unrelated database bootstrap; this does not replace the full API/DB
suite in CI. All 38 scraper tests also passed with the updated dependencies.
Exact production image scans remain necessary to verify the finding is cleared.

Policy regression tests cover severity/fix handling, exact exception scope,
expiry, malformed reports, missing output and scan-before-push ordering. Local
Docker execution remains unavailable; actual scanner/image behavior must be
verified in CI. Database and migration checks remain required after dependency
remediation.

References: [Trivy vulnerability detection](https://www.trivy.dev/docs/dev/guide/scanner/vulnerability/),
[Trivy filtering](https://trivy.dev/docs/dev/docs/configuration/filtering/), and
[Docker test-before-push](https://docs.docker.com/build/ci/github-actions/test-before-push/).

## September 8 verification update

The rebuilt CMS migration image (config
`sha256:46e9d150e03cb903a795b126d510919040ac6ce3e410597cb2e4be0af296bc11`)
passed the extended offline smoke and operator Trivy 0.70.0 scan at 02:35 UTC:
one reported finding, zero blocked findings, zero exceptions. The remaining
MEDIUM CVE-2026-11779 affects Payload 3.88.0, with no patched version listed.
The active Users collection disables local authentication and the installed
Payload unlock operation throws Forbidden in that configuration. This is code
inspection evidence for current configuration, not a scanner suppression or
proof for future configurations. See the [advisory](https://github.com/advisories/GHSA-jg8r-5jh2-v2xj).

The FastAPI candidate now resolves 0.141.1 with Starlette 1.6.0. Baseline and
candidate import all 129 paths. OpenAPI differs only by optional `input` and
`ctx` validation-error properties; the generated TypeScript/Zod client is
regenerated accordingly. Real image scan and staging acceptance remain required.
Live Google OAuth configuration and provider callback verification are pending;
local auth tests use synthetic settings and do not contact Google.

The [workspace dependency audit](dependency-audit-2026-09-08.md)
records available upgrades, intentional holds and package-manager version drift.

Framework candidate local verification: Ruff passes; mypy passes all 142 source
files; 16 workspace TypeScript tasks, 10 generated-client tests and 43 guardrail
tests pass. The existing health/email suite (3 tests) and modern-auth suite
(8 tests) pass against the dedicated test database. Two full candidate runs
stopped on PostgreSQL connection timeouts after 40 and 22 passing tests.
The old framework passed isolated 2FA tests, but its full comparison reached
105 tests before the 240-second diagnostic timeout. This does not establish the
cause of the container-side failures. The operator subsequently ran the full
frozen candidate suite on MARCUS100 against localhost: **306 passed**, 68 warnings,
297.14 seconds. This clears the host database regression gate; CI, exact image
scan and staging acceptance remain required. Warnings include local placeholder
credentials and Starlette's deprecated httpx TestClient integration. The host
recreated its virtual environment because the previous interpreter link was
invalid; do not infer that this proves the cause of earlier database timeouts.

## API Debian runtime follow-up

The operator's API image scan reported 325 findings with no policy blockers or
exceptions. Six fixable UNKNOWN entries identify two installed packages:
ca-certificates 20230311+deb12u1 and libpcre2-8-0 10.42-1. Debian provides
Bookworm security updates 20250419~deb12u1 and 10.42-1+deb12u1 respectively.
The production Dockerfile now explicitly updates both alongside curl and
checks those minimum versions. This invalidates the runtime apt layer while
retaining the builder dependency cache. Rebuild, smoke and rescan are pending;
UNKNOWN severity is not being reclassified or suppressed.

Sources: [CA certificates advisory](https://security-tracker.debian.org/tracker/DLA-4726-1),
[PCRE2 advisory](https://security-tracker.debian.org/tracker/CVE-2026-86145).

The HIGH list repeats source-package CVEs across related binary packages,
especially util-linux and curl; counts are finding instances, not unique CVEs.
No blanket non-applicability decision has been made for those findings.
Operator checks of the earlier image found Perl pointer size 8 and Archive::Tar
unavailable on its configured module paths. These support excluding the 32-bit
Perl condition and missing archive module from current applicability, without
scanner exclusions. SQLite and the other Perl findings remain under review.
