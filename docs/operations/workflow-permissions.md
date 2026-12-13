# Workflow permissions and required checks

**Status:** Active runbook (decision #3630 (b), owner decision on #3630)  
**Owner:** Barrels Grenada  
**Last updated:** 2026-12-13

## Why

Pinning a required check to the GitHub Actions app (`integration_id: 15368`)
stops other apps from faking it, but not a workflow. A workflow on any pushed
branch that asks for `checks: write` or `statuses: write` can create a check or
status named like a required one, and GitHub shows it as coming from the
Actions app. Three layers close this:

1. **Least-privilege tokens.** Every workflow declares a top-level
   `permissions:` block (read-only, or `{}`). A job that needs more declares it
   on the job. `scripts/guardrails/workflow-permissions.test.mjs` fails when:
   - a workflow has no top-level `permissions:`;
   - any workflow or job requests `checks: write` or `statuses: write`
     (one recorded exception: `smokeshow.yml` posts a `smokeshow` status that
     is not a required context; the test asserts that);
   - a workflow-wide token gains a new write scope (put it on the job).
2. **CODEOWNERS.** `/.github/workflows/` is owned by the owner, so a workflow
   change asks for the owner's review (and blocks the merge once code-owner
   review is required by the ruleset).
3. **Require workflows to pass (owner step, below).** The result then comes
   from the workflow file on the base branch, not from a name a branch claims.

## Owner step: "Require workflows to pass before merging"

Needs a plan that offers it for repository rulesets (Team or Enterprise
organisation). Check first: Settings > Rules > Rulesets > Protect dev > Add rule;
if "Require workflows to pass before merging" is missing, the plan does not
include it and layers 1 and 2 are the protection.

1. Settings > Rules > Rulesets > **Protect dev** > **Add rule** > **Require
   workflows to pass before merging**.
2. **Add workflow**: repository `barrels-grenada/grenmet`, path
   `.github/workflows/ci-web.yml`, ref `refs/heads/dev`. Repeat for
   `ci-api.yml` and `ci-api-client.yml`.
3. Save, then export the ruleset into `infra/github/rulesets.json` so
   `Rulesets match snapshot` stays green (a PR that touches `infra/` is
   owner-merge).
4. Open a test PR that changes a CI workflow on its branch and confirm the
   merge box runs the workflow from `dev`, not the branch copy.
