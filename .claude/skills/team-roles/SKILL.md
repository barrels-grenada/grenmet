---
name: team-roles
description: Runs multi-role work with the role briefs (planner, architect, builder, designer, api-engineer, integrator, code-reviewer, security-reviewer). Use when a task spans planning, API, web and tests, when the user says "use the planner", "get a review" or "split this by role", or a change needs a fresh-context review.
---

# Team roles

The role briefs are plain Markdown in `.claude/agents/<role>.md`, identical for both tools. Each lists the tools the role needs; stay inside that list.

## Pick the roles

| Need | Role |
| --- | --- |
| Vague request, no acceptance criteria | `planner` |
| Schema, API contract or multi-layer design | `architect` |
| FastAPI code under `apps/api/fastapi` | `api-engineer` |
| How a screen looks, reads and works, and its code under `apps/web` or `packages/ui` | `designer` |
| Join a page and its API in one PR, with the end-to-end test and green CI | `integrator` |
| Review of a finished diff | `code-reviewer` |
| Auth, permissions, public routes, CI or dependency changes | `security-reviewer` |
| One whole task built end to end in its own worktree, stopping at an open PR | `builder` |

Use only the roles the task needs. A small fix needs one role or none.

## Run a role

1. Write a brief: the task, the files, the acceptance criteria and what is out of scope. A role sees only its brief. For a new screen or changed flow, the lead passes the `designer` its references. For a pinned issue, add its hash and the command of `factory-run` step 2: the role that opens the PR recomputes it right before and stops if it changed.
2. Start the role with a clean context:
   - **Claude Code:** delegate to the subagent with the role's name.
   - **Codex:** use a fresh native subagent when available, or an isolated CLI session. Tell it to read `.claude/agents/<role>.md` and follow the brief. Create a user-visible chat only when the user explicitly requests one.
3. Read the role's result. It must list the commands it ran with pass or fail, the files changed and known risks. Send it back if any of those is missing.

## Order

`planner` → `architect` (if the design is open) → `integrator` (contract) → `designer` and `api-engineer` → `integrator` (join, opens the PR) → `code-reviewer` + `security-reviewer` → `/land`.

The role that builds opens the PR; the lead starts at the review and lands it.

API work goes before web work, because web types come from the generated client.

## A page and its API

Use `designer`, `api-engineer` and `integrator` together when a feature has a page AND an API. For a small change, or only one half, one `builder` or one of the two does it.

1. The `integrator` writes the contract in a few lines: path, permission key, fields, error answers.
2. `designer` and `api-engineer` build at the same time from it, each on its own branch in its own worktree. Never two writers in one worktree, not even in different folders.
3. Until the client exists, the page keeps its pretend data in one clearly named file.
4. A contract change goes through the `integrator`, who tells both.
5. The `integrator` brings both branches into its own, API first, and opens the only PR.
6. The integrator removes no contributor's worktree. It checks branch and head against the handoff and shows `node scripts/agents/worktree-clean.mjs --root ~/worktrees/grenmet`; the lead or owner removes.

## Who uses which skill

Roles that write have the Skill tool and name their skills in their brief. Reading roles have none, because some skills write or merge: they read the checklists their brief names. These skills belong to the lead:

| When | Skill |
| --- | --- |
| Work spans roles, or a fresh review is needed | `team-roles` |
| A pull request is ready to land | `land` |
| A production release is prepared | `release` |
| The unattended factory runs, or is improved | `factory-run`, `factory-improve` |
| A built change is to be tried in the running app | `verify` |
| The owner wants to see an app live | `preview` |
| The owner wants to learn, or to test a plan | `teach`, `grilling` |
| Finished worktrees pile up (the owner starts it) | `worktree-cleanup` |

## Rules

- After the first full review of a PR, re-reviews of a standard PR cover only the delta since the last reviewed sha. A `risk:high` PR, or an agent-rules PR that needs the `Security review:` line, gets a full re-review after any merge from dev or any fix; the line names that full head.
- A reviewer is never the session that wrote the change.
- Read-only roles (`planner`, `architect`, both reviewers) edit nothing, whichever tool runs them.
- The opposing review (`docs/agents/workflow.md` → Review layers) never replaces the fresh-context one. The Codex GitHub connector's reviews are extra. Every PR needs a fresh-context `security-reviewer` pass, and a PR that changes an agent-rules file also needs the `Security review` line.
- Finish with the gates in root `AGENTS.md` (targeted tests, then push; GitHub CI is the full gate); roles do not replace them.
