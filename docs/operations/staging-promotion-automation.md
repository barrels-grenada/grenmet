# Staging promotion automation

**Status:** Built. `PROMOTE_STAGING_ENABLED` switches the automation on, `PROMOTE_STAGING_HOLD`
pauses it and a Staging Smoke gate can block a cut ([Operating it](#operating-it)).
Automatic rollback of production has its own switch, `AUTO_ROLLBACK_ENABLED`
(`docs/operations/release-runbook.md`). Today's values are in the repository's
variables on GitHub, not in this file. While the automation is on, agents never open
or merge the staging PR by hand. The owner approves production releases
(`docs/scrum.md` → Release).  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-22

The daily `dev` to `staging` promotion needs no human click. A person or agent
only reviews the result on staging. This covers `staging` only. `staging` to
`main`, release tags and production stay manual
(`docs/operations/release-runbook.md`).

## What runs

1. `promote-staging.yml` runs hourly at :17 on weekdays, 08:17 to 17:17 in Grenada
   (10 cuts a day; cron `17 12-21 * * 1-5`, UTC, no daylight
   saving), and on demand. GitHub sometimes drops a scheduled slot (#2537); the
   next hourly slot is the backup. A run with nothing to do is harmless: if
   `dev` is not ahead of `staging` it skips; if the PR is still open it is
   updated, never duplicated; if a Staging Pipeline or Staging Smoke run on
   `staging` is still queued or running it skips and the next slot retries, so
   deploys never pile up; runs of this workflow never overlap (concurrency group
   `promote-staging`, no cancelling). It does nothing unless `PROMOTE_STAGING_ENABLED` is `true` and
   `PROMOTE_STAGING_HOLD` is not `true`. It then checks that `dev` is ahead of
   `staging`, that CI is green at the `dev` head (workflows `ci-api.yml`,
   `ci-web.yml`, `ci-api-client.yml`). If CI there is still running, the slot
   waits, checking every minute and following `dev` as merges land, for up to
   25 minutes (repository variable `PROMOTE_CI_WAIT_MINUTES`, at most 35, `0`
   turns waiting off; #2849). A failed run is never waited for. It then creates or updates the one open
   `dev` to `staging` PR with a generated body (merged PRs by area and risk,
   added migrations, `risk:high` PRs and whether each has a Security review
   section, an "After merge" checklist) and turns on auto-merge.
2. GitHub merges the PR once the staging ruleset checks pass (`CI Success`,
   `Build Web Apps`, `api-client`, `Biome Check`, `Type Check`,
   `Peer Dependencies`).
3. The push to `staging` runs the Staging Pipeline and deploys.
4. `staging-smoke.yml` runs after the pipeline. On success it waits for the API
   health endpoint, runs `scripts/ops/staging-smoke.mjs` against the checks in
   `scripts/ops/staging-smoke.checks.json`, writes the job summary and comments
   the result on the promotion PR (or on the open `staging-smoke` issue). A
   failed check fails the workflow. If the pipeline itself failed, it opens or
   updates the issue "Staging deploy failed" with the run link.

Add a smoke check by appending an object to the JSON file (fields are listed in
its `_comment`); only `staging.barrels.gd` hosts are allowed.

## Where it runs

GitHub fires a schedule, and a `workflow_run` trigger, only from the workflow
files on the **default branch** (`main`). The workflow is on `main` (checked
3 Dec 2026), so the schedule and the smoke workflow fire on their own. To run
a cut out of schedule the owner dispatches it, or the lead session does when
`dev` is green and the last Staging Smoke passed, and tells the owner afterwards
(owner, 21 December 2026, staging only; `docs/scrum.md` → Release, rule 2):
`gh workflow run promote-staging.yml --ref main`. The smoke script also runs by
hand: `node scripts/ops/staging-smoke.mjs`. The promote job refuses to run from
any other branch.

Promotion does not trust stored labels: it recomputes each merged PR's tier from its files (`prRiskTier`, the labeler's classifier) and uses the higher of that and the label. An unlabelled PR, or one whose files cannot be read, counts as `risk:high` (#3408).

If any included `risk:high` PR has no Security review line in its body (the
line `Security review: no open findings (<reviewer>, <40-character head sha>)`
as a whole line, naming that PR's own head sha; a `## Security review` heading
alone no longer counts), the PR is created or updated but auto-merge is **not** armed; the body and job
summary say so and the owner decides. This recap only reports what the body
says; the real gate is the merge hook's `REVIEW_LINES` check
(`.claude/hooks/block-dangerous-git.mjs`), which also matches the sha against
the PR head before an agent may merge. After arming, the script re-checks `dev`;
if `dev` moved, it refreshes the body and re-checks the CI gate, and if the gate
fails it runs `gh pr merge --disable-auto`. The CI gate needs the latest run of
`ci-api.yml`, `ci-web.yml` and `ci-api-client.yml` for the exact `dev` head to
be a success. The armed head is recorded at the end of the PR body.

Auto-merge arms on the moving `dev` head: the PR head is the `dev` branch
itself, so new merges into `dev` change what would be promoted. The script pins
the armed commit with `--match-head-commit` and re-arms after a refresh. The
staging ruleset's required checks are the final gate; the script's own CI check
is an extra, not a replacement.

Only merge commits belong on `dev`. The script reads the first-parent commits in
`origin/staging..origin/dev`. It refuses when any has fewer than two parents (a
squash or rebase, whatever its subject says), has a subject that is not
`Merge pull request #N from` (the merge-queue form qualifies), or names a PR
that GitHub does not report as MERGED by that exact commit. It names each
commit, opens or edits no PR, and disables auto-merge on any existing promotion
PR, so nothing stays armed. A red dev CI run disarms the same way (#3449). The
owner restricts the `dev` ruleset to merge commits so this cannot happen.

## Why a token, not GITHUB_TOKEN

A PR created with the default `GITHUB_TOKEN` does not trigger other workflows,
so the required CI checks would never run on it and auto-merge would wait
forever. The workflow therefore uses the secret `PROMOTE_STAGING_TOKEN` and
stops with a clear error if it is missing. A GitHub App token works the same
way. The smoke workflow only comments and opens issues, so the default token is
enough there.

## Cloudflare cron trigger (#3421)

GitHub's scheduler drops or delays `promote-staging.yml` runs by hours (10 Dec
2026). The Worker `infra/workers/promote-trigger/` dispatches the workflow
(`POST .../actions/workflows/promote-staging.yml/dispatches`, `{"ref":"main"}`)
at the same hourly weekday slots. The first minute in the Worker cron
(`17,48 12-21 * * MON-FRI` UTC) dispatches and the second checks for a start.
The GitHub schedule stays
as a fallback; the workflow is idempotent, so a double run is harmless. The
Worker has no fetch handler, never logs the token (the status code is in the error), and a non-204 answer
fails the cron invocation so it shows in Cloudflare. Nothing deploys it from CI.

At :48 the Worker checks starts of `promote-staging.yml` on `main`. If the
planned start is more than 30 minutes overdue, it opens one issue labelled
`staging-promotion-missed`. Further misses leave that issue open. The next
check that sees a start at or after the missed time closes it. This checks
workflow starts only. A successful deployment is a separate check. The
monitor stays quiet while held or disabled. Until the token has the two
extra rights below, GitHub answers 403 and the check does nothing, without
failing. Any other API error fails the check in Cloudflare. Dispatch is a
separate invocation and is not affected.

**Every change to `wrangler.jsonc` requires the owner to redeploy.** From
`infra/workers/promote-trigger/` run `pnpm exec wrangler deploy`, then compare
Triggers with the file. A stale or stopped Worker can miss both events.

Owner setup:

0. Do not create the token until #3426 is merged.
1. Create a dedicated fine-grained token on GitHub (not one shared with
   anything else): repository `barrels-grenada/grenmet` only, permission
   Actions read and write for dispatch and run history. The monitor also needs
   Variables read for the switches and Issues read and write for alerts.
   Grant these on the existing token when upgrading and create the repository
   label `staging-promotion-missed` before enabling checks. Keep the same token
   account on renewal so it can find its own issues. Set a
   90-day expiry and diarise the renewal.
2. From `infra/workers/promote-trigger/`, store it:
   `pnpm exec wrangler secret put GITHUB_DISPATCH_TOKEN` (paste at the prompt).
3. Deploy: `pnpm exec wrangler deploy`.
4. Check: Cloudflare, Workers, `promote-trigger`, Triggers shows the combined cron.
   The Worker writes no success log line: after the next slot, a successful
   cron invocation in Cloudflare and a `workflow_dispatch` run of
   `promote-staging.yml` in the Actions tab mean dispatch worked. Check the
   separate :48 invocation too. A failure shows as
   a failed invocation with the status code in the error.

What the token can do. Actions write is wider than "promote staging": the
holder can dispatch any `workflow_dispatch` workflow in this repository, with
any inputs, on any branch, and can cancel or re-run runs. A dispatched
workflow that targets an environment with no required reviewers runs with that
environment's secrets without a human click (check Settings, Environments for
which ones have reviewers; every environment except `production` has no
required reviewers, with these branch policies: `build` (dev), `staging`
(staging), and `cloudflare-preview`, `production-backup`,
`production-monitoring`, `staging-backup`, `staging-monitoring` and
`staging-promotion` (main)). The restore-drill dispatch input risk is tracked in
#3426. The additional permissions allow reading repository variables and
editing repository issues. The Worker dispatches only `{"ref":"main"}` to
`promote-staging.yml`, but anyone with Workers edit rights on the Cloudflare
account can redeploy the Worker or read the secret's use, so treat that
permission as equal to this token. Keep the token dedicated, expiry at 90 days,
and revoke it on any doubt.

Token expired: the cron fails with status 401 in Cloudflare; create a new token
and repeat step 2.

## Owner one-time setup

- [ ] Settings, Environments: create `staging-promotion`, restrict it to the
      default branch.
- [ ] Settings, General: enable **Allow auto-merge**.
- [ ] Create a fine-grained personal access token for this repository only.
      Minimum permissions, from what `scripts/ops/promote-staging.mjs` does
      (it lists workflow runs, lists, creates and edits pull requests, and
      turns auto-merge on or off): Pull requests read and write, Actions read,
      Metadata read (always on). Issue #1011 also lists Contents read and
      write; the script never writes repository contents itself, but turning
      on auto-merge may need Contents write, so keep it until a real run
      proves Contents read is enough. The workflow's own `permissions` block
      (contents read, pull requests write) only limits the default token, not
      this one.
      Add it as the secret `PROMOTE_STAGING_TOKEN` of a GitHub Environment named
      `staging-promotion` (Settings, Environments), with deployment branches
      limited to the default branch, not as a repository secret. The token's user
      must be allowed to merge into `staging` under the ruleset. Do not give it
      admin rights or bypass.
- [ ] Secrets `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` (the Cloudflare
      Access service token for `*.staging.barrels.gd`) in the `staging-e2e`
      environment. The smoke test sends them only as headers.
- [ ] Variables: leave `PROMOTE_STAGING_HOLD` unset. Merge the PR that adds
      this automation, then set `PROMOTE_STAGING_ENABLED` to `true`.
- [ ] Run once by hand with dry run to read the body, then once for real.

## Operating it

- **Hold:** set the variable `PROMOTE_STAGING_HOLD` to `true`
  (`gh variable set PROMOTE_STAGING_HOLD --body true`). New runs stop. A PR
  already open with auto-merge on still merges; disable it with
  `gh pr merge <num> --disable-auto`. Clear the hold with
  `gh variable delete PROMOTE_STAGING_HOLD`.
- **Turn off:** `gh variable set PROMOTE_STAGING_ENABLED --body false`.
- **Smoke gate:** before it opens a PR, the workflow reads the newest finished
  automatic Staging Smoke run. If that run did not succeed, the promotion fails with
  "Promotion blocked". Only automatic runs count: a smoke run started by hand does not
  clear the gate. When there is no finished automatic run at all, the cut goes on.
  Re-run the failed run until it is green (`gh run rerun <run-id> --failed`). When the fix
  itself must ship through a
  promotion, the owner sets the gate off for that cut
  (`gh variable set PROMOTE_STAGING_SMOKE_GATE --body off`) and removes it
  afterwards (`gh variable delete PROMOTE_STAGING_SMOKE_GATE`). Only the value
  `off` turns the gate off. An agent never changes this setting. A dry run, a held run and a
  switched-off workflow do
  not run the gate.
- **Run once by hand:** `gh workflow run promote-staging.yml` (add
  `-f dry_run=true` to only print the body). `dry_run` is the workflow's only
  input: a manual run still needs the switch on, no hold and a passing smoke gate.
- **It skipped:** read the run summary. Usual reasons: switch off, hold on,
  `dev` not ahead, dev CI red, or dev CI still running after the wait (the next
  backup slot, the next day, or a manual run, retries).
- **The staging deploy failed:** open the "Staging deploy failed" issue and the
  linked run, fix on a task branch through `dev`, and set
  `PROMOTE_STAGING_HOLD=true` meanwhile. The workflows never set variables.
- **Smoke failed:** read the PR comment or the `staging-smoke` issue. Fix
  forward through `dev` or hold promotions.
- **Token expired or missing:** the run fails with "PROMOTE_STAGING_TOKEN is
  missing". Create a new token and update the secret.

## Secrets and production

The Staging Pipeline reaches `deploy.yml` with `secrets: inherit`, and
`deploy.yml` reads its deploy credentials (database passwords, `SECRET_KEY`,
`RESEND_API_KEY`, SSO client secrets and others) from **environment** secrets,
so staging and production hold separate values. The only repository-level
secrets left are `ANTHROPIC_API_KEY`, the `DOCKERHUB_*` pair and
`TURBO_REMOTE_CACHE_SIGNATURE_KEY`. What the workflows do guarantee is that a staging run deploys only
from `refs/heads/staging` onto the `staging` self-hosted runner, and production
deploys only from `refs/tags/v*` on the `production` runner and environment.
The automation here never reads those secrets: `PROMOTE_STAGING_TOKEN` lives in
the `staging-promotion` environment and appears only in `promote-staging.yml`,
and the Access service token is used only by the smoke workflow, which runs the
default branch's script. A guardrail test pins these. Issue #970 tracks the remaining owner settings
(environment branch rules and missing environment secrets).

## What a person still reviews

The smoke result (PR comment) and the signed-in checks with the staging test
account, including pages the smoke test cannot see. Nothing here counts as
acceptance.

## Agent rule

The agent-side rule for the promotion PR (agents leave it to the workflow and do not
open or merge it by hand) is in [agent workflow](../agents/workflow.md); the earlier
proposed `AGENTS.md` wording is no longer needed.

## Safety rails

Staging only; refuses any other base. Default off. Minimal permissions
(contents read, pull requests write, issues write). Actions pinned by full SHA.
Concurrency groups prevent overlapping runs. No admin bypass; the owner's
ruleset checks still gate the merge. Guardrail tests:
`scripts/guardrails/staging-promotion.test.mjs`.
