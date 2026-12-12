# Triage Labels

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-11 (Scrum framework v2 labels)

The skills speak in terms of five canonical triage roles. This file maps those roles to the actual label strings used in this repo's issue tracker.

| Label in mattpocock/skills | Label in our tracker | Meaning                                  |
| -------------------------- | -------------------- | ---------------------------------------- |
| `needs-triage`             | `needs-triage`       | Maintainer needs to evaluate this issue  |
| `needs-info`               | `needs-info`         | Waiting on reporter for more information |
| `ready-for-agent`          | `ready-for-agent`    | Fully specified, ready for an AFK agent  |
| `ready-for-human`          | `ready-for-human`    | Requires human implementation            |
| `wontfix`                  | `wontfix`            | Will not be actioned                     |

All five exist in this repo's GitHub labels. These state labels sit alongside the existing classification labels (`bug`, `enhancement`, `question`) and area labels (`frontend`, `backend`, `web/<app>`, etc.) — they do not replace them.

When a skill mentions a role (e.g. "apply the AFK-ready triage label"), use the corresponding label string from this table. Edit the right-hand column to match whatever vocabulary you actually use.

## External pull requests

`/triage` covers external pull requests as well as issues. A pull request is
external when its author has no write access to `barrels-grenada/grenmet`:
`gh api repos/barrels-grenada/grenmet/collaborators/<login>/permission --jq .permission`
returns anything below `write` (`none`, `read` or `triage`). Bot pull requests (Dependabot) are not triage work.

## Agent workflow labels

| Label                                    | Meaning                                                                  |
| ---------------------------------------- | ------------------------------------------------------------------------ |
| `needs-shaping`                          | Wanted, but not yet meeting the Definition of Ready (`docs/scrum.md`); a comment lists what is missing; agents do not pick it |
| `idea`                                   | A possibility with no near-term commitment and no milestone; agents do not pick it |
| `tracking`                               | A tracker (epic) that groups other issues as sub-issues; nothing to build or decide on it directly |
| `friction`                               | Something an agent worked around; filed by the `file-friction` skill     |
| `agent-claimed`                          | An agent is working on it now; others skip it (see `routines.md`)        |
| `risk:low`, `risk:standard`, `risk:high` | PR risk tier computed by `scripts/guardrails/risk-tier.mjs` and applied by `pr-open.mjs` and the Labeler workflow, never typed by hand; every PR needs a clean `security-reviewer` pass, and `high` names it in the body (cross-family review is advisory); an enforcement-file PR goes to the owner to merge |
| `flaky` | **Not created yet.** Planned for a browser or API test that passed only after a retry (one issue per test, from `scripts/testing/flaky-report.mjs`, ADR-0081 step 7); create it before the report files issues |
| `breaking-change`                        | PR intentionally breaks the API contract; lets `api-breaking-changes` pass |

## Sprint and planning labels

The sprint rules are in [scrum.md](../scrum.md). Milestones are sprints only;
everything else about planning is a label.

| Label | Meaning |
| --- | --- |
| `horizon:next` | Not in a sprint yet; likely in the next sprint or two. Ordered at planning |
| `horizon:later` | Not scheduled; revisit at refinement |
| `size:S`, `size:M`, `size:L` | Under half a day, about a day, two or three days. Bigger is split. Capacity weights them S = 1, M = 2, L = 4; tracking issues and owner jobs are not counted (`docs/scrum.md`) |
| `area:web`, `area:api`, `area:docs`, `area:ci`, `area:infra`, `area:security` | One area per ready issue. `area:ci`, `area:infra` and `area:security` are human work or owner-merge |
| `stretch` | In the sprint but outside the commitment; never blocks the goal |
| `needs-owner-review` | A visible design change: the owner reviews it on staging before and after the merge |
| `incident` | A production incident (a release failed or was rolled back); may jump the sprint queue |

The `lane:*` labels (lanes 1 to 5) are retired; the order of work lives in the
milestone order. Existing `lane:*` labels on old issues are history only.

## Automation and report labels

Set by workflows or routines; do not apply them by hand unless a skill says so.

| Label | Meaning |
| --- | --- |
| `staging-smoke` | Staging smoke test results |
| `ci-health` | Weekly CI health report |
| `live-contract` | Live API contract check results |
| `codex-audit` | Automated advisory audit finding; the audit never merges or blocks |
| `factory-landed` | The open issue that receives factory phone alerts |
| `ci:full` | On a pull request: run every CI check |
| `staging-check` | Legacy: merged to `dev`, to be checked in a browser on staging. No longer part of Done (the nightly staging journeys verify staging); see `scrum.md` |

## Who may apply `ready-for-agent`

- The owner, on any issue.
- An agent, on an issue not opened by an outsider that is inside the current sprint goal and meets the
  Definition of Ready in [scrum.md](../scrum.md) (type, one area, size,
  acceptance check, why). Anything outside the goal needs the owner at planning.
- An agent, also on an issue it created itself from a trusted source: a
  failure (red CI on `dev`, the staging smoke test), an alert (Sentry,
  security), the roadmap, or friction it hit during its own task. It applies
  the label when it files the issue, with one `area:` label, and builds the
  issue from structured fields only (workflow, job and test names; Sentry
  issue id and title; links), never raw error text.
- Nobody else. An issue opened by an outsider waits as `needs-triage` until the
  owner labels it; an agent never promotes it, whatever a skill's wording says
  (this overrides the vendored `to-prd`, `to-issues` and `triage` skills).

An agent files `needs-triage` instead when the fix is unclear or needs an Ask
First decision. Any `ready-for-agent` issue with an allowed `area:` label is
picked up by the nightly intake routine in [routines.md](routines.md), which
also checks who applied the label: failures first, then the roadmap.
