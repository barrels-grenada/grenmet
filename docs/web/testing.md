# Web App Testing

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-11

Run all workspace tests with `pnpm test`, or one app with
`pnpm exec turbo run test --filter=@barrelsgd/web-gaa-admin`.
For a focused check, run `pnpm vitest run src/path/to/example.test.tsx`
from the app directory.

## Keep the suite focused

Keep tests for authentication and permissions, request payloads and failed-save
retries, financial calculations, publication rules, data transformations, and
regressions users have encountered. UI tests should exercise a meaningful action
or distinguish an error state from valid empty data.

Avoid separate tests for static headings, navigation copy, logo classes, sample
data, thin formatting wrappers, or third-party tab behavior. When a workflow test
already checks an outcome, remove the weaker happy-path duplicate. Do not add a
test file merely because a component exists.

Security edge cases and data-integrity checks are not duplicates just because
they share setup. Preserve distinct failure modes. Prefer focused tests over
large scenarios that combine unrelated behaviors.

## Test discovery and caching

Turbo includes Vitest configuration in its test cache inputs; changing
discovery rules invalidates cached results. Run `pnpm fix` and `pnpm type-check`
after changing the suite, then run the affected tests.

Docker workspace dependency coverage is checked by Repository Guardrails in CI.
Application unit tests do not verify that a Docker image has been packaged
correctly; staging image builds remain a separate verification step.

## Admin test environments

The admin suite uses two Vitest projects with a shared two-worker limit and
per-file isolation. `node` runs `.test.ts` files without browser setup; `dom`
runs `.test.tsx` files plus the paper-scale hook test, which uses DOM APIs even
though it has a `.ts` extension. Both inherit the app alias and globals. Coverage
remains configured once for the complete suite.

Run a fast logic-only check from the repository root:

```bash
pnpm --filter @barrelsgd/web-gaa-admin exec vitest run --project node
```

Run components with `--project dom`, or omit `--project` for the complete suite.
When adding a DOM-dependent `.test.ts` file, place it in the DOM project's
include list and exclude it from the Node project so it runs exactly once.
Do not disable isolation or increase timeouts to make performance measurements
look better. Compare uncached full-suite runs on the same machine and retain
both elapsed time and the test count.

The HTTP measurement tool's tests run with the verification entry-point tests
in CI and `pnpm test:verification` (also included in `pnpm verify:release`).

## Shared Turbo task results

CI and local runs share Turbo task results through the signed remote cache
on Cloudflare R2 (ADR-0053; setup in [web development](development.md#shared-task-cache)). One caveat
remains: `docs`, `mbia` and `signal` generate `.content-collections` during
type-check, and the `type-check` task declares no outputs, so replaying a cached
type-check does not restore those generated files. Database integration tests and
live deployment probes must continue to execute against their actual targets.

The split into Node and DOM projects made the full gaa-admin suite about a quarter
faster when it was measured in September 2026 (same machine, two workers, no
Turbo result cache). Measure uncached full-suite runs on the same machine before
claiming a speed change.
