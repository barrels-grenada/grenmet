# Workflow permissions and required checks

**Status:** Active runbook (decision #3630 (b), owner decision on #3630)  
**Owner:** Barrels Grenada  
**Last updated:** 2026-12-13

## Why

Pinning a required check to the GitHub Actions app (`integration_id: 15368`)
stops other apps from faking it, but not a workflow. A workflow on any pushed
branch that asks for `checks: write` or `statuses: write` can create a check or
status named like a required one, and GitHub shows it as coming from the
Actions app.

## What stops forgery, and what does not

**Only layer 3, the ruleset rule, stops forgery. The owner must not skip it.**

A pushed branch, or a pull request from the same repository, runs its own
copies of the workflow files. Such a branch can add `checks: write` or
`statuses: write`, or rename a job to "CI Success" that simply exits 0. Layers 1
and 2 never run before that happens: they act only when the pull request is
merged, and they do not prevent the forged check from appearing.

1. **Least-privilege tokens (detection at merge time).** Every workflow declares
   a top-level `permissions:` block (read-only, or `{}`). A job that needs more
   declares it on the job. `scripts/guardrails/workflow-permissions.test.mjs`
   fails when:
   - a workflow has no top-level `permissions:`;
   - any workflow or job requests `checks: write` or `statuses: write`
     (one recorded exception: `smokeshow.yml` posts a status with context
     `coverage`, which is not a required context; the test asserts that);
   - a workflow-wide token gains a new write scope (put it on the job).

   The test is a guardrail for honest changes. The branch under attack can
   edit or delete the test itself.
2. **CODEOWNERS (a lock at merge time).** The hooks, agent settings, rulesets and
   CODEOWNERS itself are owned by the owner. The `dev` ruleset requires
   code-owner review (ADR-0084; the owner is the only bypass, the agent App is
   not), so an agent cannot merge those. Since 24 Dec 2026 workflows and guardrail
   scripts are not owned: an agent merges them with a clean security review.
   The `staging` and `main` rulesets still only route a review request.
3. **Require workflows to pass (owner step, below).** The result then comes
   from the workflow file on the base branch, not from a name a branch claims.
   This is the only layer that works against a hostile branch.

Known, pre-existing risk: the smokeshow job holds `statuses: write`, which can
set any status context, not only `coverage`. It is acceptable because the job
runs only for pushes to `main`, inside a branch-locked environment, and the
required checks are pinned by layer 3. The smokeshow action is pinned by
version (`smokeshow==0.4.0`), not by hash.

## Owner step: "Require workflows to pass before merging"

Needs a plan that offers it for repository rulesets (Team or Enterprise
organisation). Check first: Settings > Rules > Rulesets > Protect dev > Add rule;
if "Require workflows to pass before merging" is missing, the plan does not
include it and check forgery by a pushed branch stays possible: layers 1 and 2
only detect it at merge time.

1. Settings > Rules > Rulesets > **Protect dev** > **Add rule** > **Require
   workflows to pass before merging**.
2. **Add workflow**: repository `barrels-grenada/grenmet`, path
   `.github/workflows/ci-web.yml`, ref `refs/heads/dev`. Repeat for
   `ci-api.yml` and `ci-api-client.yml`.
3. Save, then export the ruleset into `infra/github/rulesets.json` so
   `Rulesets match snapshot` stays green (a PR that touches `infra/github/` is
   owner-merge).
4. Open a test PR that changes a CI workflow on its branch and confirm the
   merge box runs the workflow from `dev`, not the branch copy.
