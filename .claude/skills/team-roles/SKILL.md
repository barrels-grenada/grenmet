---
name: team-roles
description: Runs multi-role work with the role briefs (planner, architect, builder, api-engineer, web-engineer, qa-engineer, code-reviewer, security-reviewer). Use when a task spans planning, API, web and tests, when the user says "use the planner", "get a review" or "split this by role", or a change needs a fresh-context review.
---

# Team roles

The role briefs are plain Markdown in `.claude/agents/<role>.md`, identical for both tools. Each lists the tools the role needs; stay inside that list.

## Pick the roles

| Need | Role |
| --- | --- |
| Vague request, no acceptance criteria | `planner` |
| Schema, API contract or multi-layer design | `architect` |
| FastAPI code under `apps/api/fastapi` | `api-engineer` |
| Next.js code under `apps/web` or `packages/ui` | `web-engineer` |
| Tests from acceptance criteria, or a regression test | `qa-engineer` |
| Review of a finished diff | `code-reviewer` |
| Auth, permissions, public routes, CI or dependency changes | `security-reviewer` |
| One whole task built end to end in its own worktree, stopping at an open PR | `builder` |

Use only the roles the task needs. A small fix needs one role or none.

## Run a role

1. Write a brief: the task, the files, the acceptance criteria and what is out of scope. A role sees only its brief.
2. Start the role with a clean context:
   - **Claude Code:** delegate to the subagent with the role's name.
   - **Codex:** use a fresh native subagent when available, or an isolated CLI session. Tell it to read `.claude/agents/<role>.md` and follow the brief. Create a user-visible chat only when the user explicitly requests one.
3. Read the role's result. It must list the commands it ran with pass or fail, the files changed and known risks. Send it back if any of those is missing.

## Order

`planner` → `architect` (if the design is open) → `qa-engineer` → `api-engineer` → `web-engineer` → `code-reviewer` (+ `security-reviewer`) → `/commit`.

API work goes before web work, because web types come from the generated client.

## Rules

- After the first full review of a PR, re-reviews of a standard PR cover only the delta since the last reviewed sha. A `risk:high` PR, or an agent-rules PR that needs the `Security review:` line, gets a full re-review after any merge from dev or any fix; the line names that full head.
- Repo searches use the Explore agent with `model: haiku`, passed explicitly, never a general-purpose agent.
- A reviewer is never the session that wrote the change. If the author was Codex, reviewing in Claude Code (or the reverse) is better still.
- Read-only roles (`planner`, `architect`, both reviewers) edit nothing, whichever tool runs them.
- Codex's review of the PR is advisory only and never counts as the review: treat its findings as claims to check. The Codex GitHub connector is not connected. Every PR needs a fresh-context `security-reviewer` pass, and a PR that changes an agent-rules file also needs the `Security review` line (`docs/agents/workflow.md` → Merging into dev). The `ai-review.yml` workflow is retired and the `factory-review` worker is advisory; neither merges.
- Finish with the gates in root `AGENTS.md` (targeted tests, then push; GitHub CI is the full gate); roles do not replace them.
