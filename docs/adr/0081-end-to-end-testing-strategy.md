# ADR-0081: End-to-end testing strategy

## Status

Accepted 8 Dec 2026 (owner decision; parent plan #1259). The owner chose to
**gate releases**: a production release waits for green staging journeys on the
exact commit being shipped. "Where we are" is the 8 Dec 2026 baseline. Built
since (checked 12 Dec 2026): every slice in the table below. Pull requests run
the affected apps' `@smoke` journeys, salesbus included (`e2e.yml`, #3550,
#3554, #3562); the nightly write-method Schemathesis run is `fuzz-writes.yml`
(#3074, closed 11 Dec). Issue #3067 stays open until its last piece, the
guardrail that every journey app has a `@smoke` spec (#3591), lands. The release
gate is `staging-smoke.yml` (`verify` job) and `pipeline-prod.yml`.

## What a full-journey test is

A full-journey test acts like a real person. It opens a browser, types into the
real page, and then checks that the whole chain worked: browser, the Next.js
app, the API, the database, the background worker, and the email or outside
message that should come out at the end. A unit test checks one small part
alone; an API test checks the server alone. A journey is the only test that
notices when the parts are each fine but do not fit together, for example a
sign-up page that works and an emailed code that never arrives.

Journeys are slow and sometimes flaky, so we write few of them (10 to 20) for the
paths that matter most, and keep the rest of the testing in cheaper layers
(the "testing trophy" and the Google testing blog, linked below, make the same
point).

## Where we are (verified on origin/dev, 8 Dec 2026)

- **API tests:** strong integration tests on a real database. The API has 982
  OpenAPI operations and nothing counts how many a test calls. Schemathesis
  (`apps/api/fastapi/tests/test_api_fuzz.py`, marker `fuzz`) covers GET only.
- **Pull request journeys** (`.github/workflows/e2e.yml`): five apps (auth,
  bookings, cap, gaa-admin, gms; specs in `apps/web/<app>/e2e/`) run against
  the API from source, Postgres and `next start` builds, prepared by
  `scripts/verification/e2e-api.sh`. Only auth signs in. No retries, not a
  required check, one serial job of about 8 to 9 minutes. The salesbus spec
  (`apps/pwa/salesbus/e2e/driver-day.spec.ts`) never runs. No email is sent:
  the stack points `SMTP_HOST` at an unreachable name.
- **Staging journeys** (`tests/staging/`, run by `staging-smoke.yml` after the
  Staging Pipeline): the workflow checks out the **default branch**, not the
  deployed commit, and 8 of the last 20 runs failed (two-step code, #2899;
  selector drift, #2113). They do not gate `mark-verified` or any release.
- **Production:** probes (`scripts/monitoring/probe.py`) and live contract
  checks (#2927) are built; the signed-in parts wait on test accounts.

## Evidence

- The 8-of-20 staging failure rate and the main-branch checkout are in
  `.github/workflows/staging-smoke.yml` and its run history; the failures were
  the two-step code (#2899) and selector drift (#2113).
- Production's reliance on `staging-verified-tree-<tree>` is in
  `scripts/ci/promote-images.mjs` and `docs/operations/release-runbook.md`.
- The 982-operation count comes from `openapi.json`; no test counts calls (#3062).

## Options considered

- **Gate on a required check on main pull requests.** Rejected: the check would
  wait on a staging run, and a flaky night would stall the daily cut.
- **Gate in the release skill only.** Rejected: an agent following the skill is
  not enforcement; the pipeline must refuse.
- **Gate on the image tag (chosen).** Smallest change; see "Where the gate sits".
- **Many more browser tests.** Rejected: slow and flaky (Google testing blog);
  10 to 20 journeys plus cheaper layers instead.
- **Test back doors on staging.** Rejected (non-goal): seeded accounts instead.

## Decision

1. **Endpoint ledger.** #3062 (already being built): a ratchet until every
   operation is called by a test.
2. **Staging journeys test what is deployed.** They check out the staging
   commit (the deployed SHA), read the deployed release from the API, and
   abort if it differs from the commit under test or changes mid-run.
3. **Release gate.** Production receives a commit only if the staging journeys
   were green on that exact commit. See "Where the gate sits". Since #1634 a
   failed journey of a parked product warns instead of blocking (`docs/testing.md`).
4. **One shared Playwright kit** (`packages/e2e-kit`, like the other
   `packages/*`): API-login `storageState` from a setup project, one seeded
   account per worker, one real two-step (TOTP) sign-in test, a unique-data
   factory, and a fake mail server (Mailpit) in the CI journeys stack so tests
   read emailed codes and confirmations. The mail server is CI and test only.
5. **10 to 20 full journeys**, each crossing browser, Next.js, API, database,
   worker and email or outside output: sign-up with the emailed code then
   two-step; a booking and its confirmation email; CAP publish to the public
   feed; an eRegister observation to a WIS2 message (stubbed broker); an HR
   approval; an Events ticket scan. Short ones are tagged `@smoke` and run per
   pull request on the apps the diff touches; the full set runs on staging.
6. **Nightly Schemathesis on write methods** against a throwaway database.
7. **Flake policy.** CI retries twice with a trace on the first retry. A test
   that passes only after a retry is flaky and gets an issue. A quarantine tag
   needs an issue link, and the test is fixed or deleted within 14 days.
   Browser journeys become a required pull request check after 2 consecutive
   green weeks.
8. **Agent test rules.** `getByRole` and `getByLabel` first; `data-testid` only
   as a stated contract; no `waitForTimeout`, `.only` or CSS/XPath locators;
   one journey per file; fixtures over deep page objects; every user-facing
   feature ships with a journey or a stated reason why not; Playwright healer
   output is reviewed like code.

**Non-goals:** test-only back-door endpoints on staging (use seeded accounts),
visual snapshot diffing (later), and production write checks.

## Where the gate sits

Production already promotes only images tagged `staging-verified-tree-<tree>`
(`scripts/ci/promote-images.mjs`, `docs/operations/release-runbook.md`;
`pipeline-prod.yml` fails with "no staging-verified-tree digests" otherwise).
Today the `mark-verified` job in `pipeline-staging.yml` adds that tag right
after the deploy, before the journeys run, so the tag means "deployed", not
"tested".

**Decision: the gate is the `staging-journeys-verified-tree-<tree>` tag.** It is applied only after
the smoke and journeys jobs pass on that SHA (a final job in
`staging-smoke.yml` that needs both). Reasons:

- It is the smallest change: one job moves and no new check or rule appears.
- It is enforced by the pipeline, so it holds for every way of releasing, not
  only when an agent follows the release skill.
- A required check on `main` pull requests cannot do it: the check would have
  to wait for a run on staging, and the daily cut would stall on a flaky
  night; the tag simply stays absent and the night is skipped, which
  `docs/scrum.md` already says ("skip, never force").
- The release skill and `docs/scrum.md` only need wording: a red journey run is
  a hard stop, and re-running journeys on the same SHA is how to unblock.

**The gate is keyed by tree, on purpose.** Staging images are built and tagged
per tree, and an identical tree is identical content, so a release commit with
a different SHA but the same tree runs the same code the journeys tested.
Decision 3 reads "that exact commit" as "that exact tree".

**A later red run supersedes an earlier pass (built in #3129).** The tag alone
is never the whole answer: a tag is not removed on failure (on GHCR, deleting a
tag deletes the whole package version, which images of other trees can share).
The rule: production also reads the newest `staging-smoke.yml` run across every
staging commit with this tree, and refuses unless that run concluded `success`.
A rerun that fails then blocks the tree even though an earlier pass left its
tag; a later green rerun unblocks it. `promote()` does this for production in
`assertNewestSmokeGreen` (`scripts/ci/promote-images.mjs`, #3129), reading the staging commit from each run title; the
transition release's old tag needs it too.

### How the tagging job gets the digests

`mark-verified` reads `needs.promote.outputs.digests` and `tree`, which exist
only inside `pipeline-staging.yml`; a job in `staging-smoke.yml` (started by
`workflow_run`) cannot read them. The tagging job therefore recomputes them
from the staging SHA: the tree is `git rev-parse <sha>^{tree}`, and the digests
are read from the registry tags `staging-sha-<commit>` that `promote staging`
already wrote (a new `promote-images.mjs verified --from-sha <sha>` mode, with
a test). If a tag is missing the job fails and the tree stays unverified.

### Separate jobs, separate powers

Three jobs, with different trust:

1. **smoke** (default branch checkout, as today);
2. **journeys** (checks out the staging commit, holds the staging secrets, has
   `contents: read` only and **no** `packages: write`);
3. **mark-verified** (checks out the default branch, runs only after 1 and 2
   pass, is the only job with `packages: write`, and never executes the staging
   commit's code).

Trade-off: running the staging commit's tests (decision 2) gives that commit's
code the staging secret, where today the default branch's copy is used so a
change on staging cannot read the Access service token (`CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET`; the staging password this once named is gone). We accept this because
staging holds only commits that already passed dev review and CI, the journeys
job cannot write packages, and the secret reaches only a staging site. Both
workflow changes are owner-merge (`.github/`).

### Tags that already exist, and the cutover

The new tagging job writes a different tag, `staging-journeys-verified-tree-<tree>`.
Trees already released stay released. The move happens in two steps, so no
staged tree loses its verification:

1. **#3064 lands.** It keeps writing the old `staging-verified-tree-<tree>` tag
   through a `verified-legacy` job, and production accepts the old tag while
   `LEGACY_VERIFIED_TAG` is true. #3064 should be merged right after a
   production release. The **transition release** is the first release that
   contains #3064. It is gated by the old tag, which is accepted for that one
   release; from the release after it, the journeys tag is required.
2. **#3114 lands after the first gated release.** It stops `verified-legacy`
   and stops production accepting the old tag. Only after #3114 is on staging
   does the owner clean up: hold new staging cuts (pause `promote-staging`),
   drain or cancel every staging run started before #3114, so no old job can
   write an old tag afterwards, then retire the old `staging-verified-tree-*`
   tags of trees never released to production.

Retirement is an owner action: agents never delete tags. On GHCR a tag cannot
be removed alone: deleting it deletes the whole package version and every tag on
that digest, and an unchanged image shares its digest with the previous tree. A
version is therefore deleted only when no tag on it belongs to a released tree,
to a newer tree's `staging-journeys-verified-tree-*` tag, or to `staging`, so
rollbacks can still pull every released digest.

The release runs `pipeline-prod.yml` and `promote-images.mjs` from the tagged
commit, so a `v*` tag cut on a commit that predates #3064 runs the old
workflow, which accepts the old tag. A check inside that workflow cannot close
this, because the tag chooses which workflow runs. The control sits where a tag
cannot choose it:

- The cleanup above removes the old tags that could be used.
- A tag ruleset restricts who can create `v*` tags, so a release tag is cut only
  by the owner or the release path.
- A merge-base check in the release workflow (refusing a tag whose commit does
  not contain the #3064 merge) adds nothing and is not part of the design: any
  commit that runs it already contains the switch-off, and a pre-#3064 commit
  runs the old workflow and never meets it.

Residual risk: until the owner has cleaned up the old tags (shared versions
stay), and for anyone allowed to create `v*` tags, a release from a pre-#3114
commit (including commits between #3064 and #3114, which still accept the old
tag) can still promote a tree that has no journeys record. The ruleset narrows
who can do this; it does not make it impossible. Rollbacks and retries of an
already-released tree go through the Deploy workflow and are unaffected.

### No override

There is no override. The owner rejected one on 9 Dec 2026, and #3104 does not
build the `workflow_dispatch` escape this ADR first proposed. A red staging
night means fix and re-run. A wrong journey is fixed on dev, and the next
staging cut carries the fix. An override is revisited only when there is a
second trusted reviewer (#3122). Reason: agents share the owner's GitHub login,
so an owner-only approval is not an independent check, and GitHub would create
an unprotected environment on the first dispatch, so the control would look
present and not be.

### How a red night shows

`pipeline-prod.yml` refuses and names the missing
`staging-journeys-verified-tree-<tree>` tag, so the release skill and the scrum master see exactly why. A red run does
not stop the next 09:00 or 17:00 staging cut; it only keeps that tree
unverified, and a later green tree carries the fix (staging takes whole dev
trees, so a later verified tree includes the earlier commits).

## Consequences

- A flaky journey now blocks a night's release until fixed, so the flake policy
  ships with the gate, not after it. Quarantine does not unblock a release: the
  gate and release readiness both refuse a quarantined staging journey (#4343).
- Staging needs seeded accounts (one per worker) and a two-step secret held as
  a repository secret; no test back doors.
- Journeys cost minutes per pull request; the `@smoke` tag and running only the
  affected apps keep that bounded.
- The API gains one additive field (the deployed release) on its ready
  response.

## Slices

| Step | Issue | Owner-merge |
| --- | --- | --- |
| 1 Endpoint ledger | #3062 | no |
| 2 Staging runs deployed commit, aborts on change | #3063 | yes |
| 3 Release gate | #3064 | yes |
| 4 Shared Playwright kit | #3065 | no |
| 4 Mailpit in the CI journeys stack | #3066 | yes |
| 5 `@smoke` per PR, salesbus spec, full set on staging | #3067 | yes |
| 5 Journey: sign-up and two-step | #3068 | no |
| 5 Journey: booking and confirmation email | #3069 | no |
| 5 Journey: CAP publish to public feed | #3070 | no |
| 5 Journey: eRegister to WIS2 | #3071 | no |
| 5 Journey: HR approval | #3072 | no |
| 5 Journey: Events ticket scan | #3073 | no |
| 6 Nightly write-method Schemathesis | #3074 | yes |
| 7 Flake policy | #3075 | partly (ruleset) |
| 8 Agent test rules and guard | #3076 | no |

Related, not duplicated: #1259 (testing plan), #2902 to #2905 (staging
journeys, smoke, a11y, phone checks), #2768 (hidden sign-in and payment
scenarios), #379 (HR journeys on staging), #2760 (agents verify UI work), #2418
(Lighthouse), #2781 (flaky test), #2927 (live contract checks).

## Sources

- [Playwright best practices](https://playwright.dev/docs/best-practices)
- [Playwright authentication](https://playwright.dev/docs/auth)
- [Playwright retries](https://playwright.dev/docs/test-retries)
- [The testing trophy and testing classifications](https://kentcdodds.com/blog/the-testing-trophy-and-testing-classifications)
- [Just say no to more end-to-end tests](https://testing.googleblog.com/2015/04/just-say-no-to-more-end-to-end-tests.html)
- [Flaky tests at Google and how we mitigate them](https://testing.googleblog.com/2016/05/flaky-tests-at-google-and-how-we.html)
- [Schemathesis in CI/CD](https://schemathesis.readthedocs.io/en/stable/guides/cicd/)
