# Agent roles and automated gates

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-12  

Agents merge their own PRs into `dev` once CI is green on the head and a
fresh-context review has no open blocking finding (owner, 21 Nov and 3 Dec 2026);
work lands by PR into `dev`. Every PR also has a clean `security-reviewer`
pass (owner, 11 Dec 2026), and agent-rules PRs carry it as a line in the body
plus a phone alert. The procedure, the file groups (agent-rules files merge
like any other PR on that line, enforcement files are owner-merge) and the
review gate are in [workflow.md](workflow.md) → Merging into dev; staging
promotion is automatic and production needs the owner's explicit authorization.
The factory runs on the owner's subscriptions with $0 extra spending; extra API
spending requires owner approval.

Claude builds and Codex reviews. Codex is advisory: its findings are claims to
check and never block a merge (the Codex GitHub connector is not connected,
#1991). The subscription-backed worker (`node scripts/agents/review-worker.mjs
--once --advisory`) is advisory too: it comments a review on the exact head
and does not merge ([review-worker.md](review-worker.md)).

Specialist roles are defined once, as Markdown briefs in `.claude/agents/`. Each
has the tools its job needs and nothing more, and reads the nested `AGENTS.md`
for the code it touches. Both tools use them through the shared `team-roles`
skill (`.claude/skills/team-roles`, which Codex reads as `.agents/skills`):

- **Claude Code** also loads the briefs as native subagents, so it can delegate by name.
- **Codex** uses a fresh native subagent when available, otherwise an isolated
  CLI review session. Capability discovery happens at runtime.

## The team

| Role | Does | Edits files | Model | Effort |
| --- | --- | --- | --- | --- |
| `planner` | Product manager and analyst: spec, acceptance criteria, thin slices, open questions | No | opus | medium |
| `architect` | Design options, trade-offs, blast radius, ADR advice | No | fable | high |
| `api-engineer` | FastAPI routes, services, migrations, OpenAPI and client sync, with tests | Yes | sonnet | medium |
| `designer` | UI and UX: how a screen looks, reads and works, and its Next.js code, against the design lane spec and generated client | Yes | opus | medium |
| `integrator` | Joins page and API in one branch and one PR: contract, client, end-to-end test, green CI | Yes | sonnet | medium |
| `code-reviewer` | Fresh-context review of a diff: correctness, contract, tests, rules | No | sonnet | medium |
| `security-reviewer` | Auth, permissions, data exposure, supply chain, migrations | No | opus | high |
| `builder` | One task end to end in its own worktree, from failing test to an open PR, under the shared-machine hard rules | Yes | sonnet | medium |

An orchestrating session hands each builder `.claude/agents/builder.md` as its brief, so the hard rules live in the repository, not in a scratch file.

### Choosing the model

The role sets the model and effort in its brief's frontmatter, so nobody switches by hand; `scripts/guardrails/agent-roles.test.mjs` checks that this table and the briefs agree and that no brief uses `inherit` (a builder on `inherit` ran on the orchestrator's most expensive model, 5 Dec 2026). The rule (owner, 24 Oct 2026, kept 6 Dec 2026): Haiku for web work, Sonnet for Python, database and general building, Fable for design (`architect`), Opus for security review. Code review stays on Sonnet. Claude does all building, Python included; Codex is a second-opinion reviewer only (owner, 9 Dec 2026), used cross-family on `risk:high` and agent-rules PRs, one PR at a time, on `gpt-6-luna` at high effort. Sources and the full reasoning: #2752.

Raise the tier, never lower it, by passing `model` or `effort` when the orchestrator starts the agent:

- `risk:high` work (auth, money, migrations, security headers): pass both `model: opus` and `effort: high` to the building role; one without the other is not enough. Its security review is spawned with `model: opus` and `effort: high`, like every security review (owner, 12 Dec 2026).
- The failure budget in `AGENTS.md` still counts every attempt on the same error, whatever the tier: at most two. When the first attempt fails, the second may run one tier up (Haiku → Sonnet → Opus, `medium` → `high`). After the second failure, stop and report to the owner; a Fable diagnosis is allowed once the budget has tripped, and escalating never buys extra attempts.
- Mechanical work with a `size:S` label (renames, doc fixes, dependency bumps, log reading) may run on Haiku at `low`, never when the issue is also `risk:high`.
- The orchestrating session runs on Fable at medium effort, as a measured test (owner, 18 Dec 2026); fall back to Opus when the weekly token budget is tight.
- Repository searches use the Explore agent with `model: haiku`, passed explicitly, never a general-purpose agent.

Record the model each run used in its run record ([run-records.md](run-records.md)) and the effort. Then the routing is judged by cost per merged PR and first-pass review rate rather than preference.

**Measured rotation.** Fable is back in use for the orchestrating session and the `architect` role as a test of the factory (owner, 18 Dec 2026). The Fable security review of every `risk:high` PR and the Fable second review of one PR in five stay off (owner, 12 Dec 2026) until the test gives token figures. Every security review, `risk:high` included, runs on Opus at high effort, and code review stays on Sonnet. Review records do not yet carry findings (only `pr`, `accepted`, `review_minutes`), so write what each review caught, and which model, in that review's PR comment; compare from those comments after 20 samples or 2 weeks.

### Hand-back format

The orchestrator keeps every report in its context for the rest of the session, so reports are short and fixed; detail goes on the PR or issue.

- **Builders and engineers** (at most 200 words): `PR` number, full head sha and base · `Result` in one line with the numbers that matter · `Files` changed (count and main paths) · `Tests` run with the commands and pass and fail counts · `Risks and unverified` · `Blockers` (or none) · `Worktree`: dependencies installed or not. These cover what the `team-roles` skill checks before accepting a hand-back.
- **Reviewers** (at most 300 words): `Verdict` (no blocking findings / blocking findings; security: no open findings / open findings) · `Findings` ranked, each with `file:line`, the scenario and the fix · `Not checked`.
- **Planner and architect**: the document asked for, then `Open questions`.

## Handoffs

```text
request → planner (spec, slices)
        → architect (only if schema, API contract or several layers change)
        → integrator (contract in a few lines, when there is a page and an API)
        → designer + api-engineer (own branches, at the same time)
        → integrator (one branch, end-to-end test, opens the one PR; without one, the role that builds opens it)
        → code-reviewer + security-reviewer on every PR
        → CI green → the lead lands that PR (`land` skill)
        → agent merges into dev (owner merges enforcement files) → phone alert → promote-staging.yml cuts dev → staging on its schedule (workflow.md → Staging and production) → owner approves the daily production release (morning summary, `docs/scrum.md` → Release)
```

Use it for work that spans roles. A small fix needs one role or none. Name the
role ("use the planner", "get a code review") or let the `team-roles` skill
select it. A role sees only the brief you give it, so name the files, the
acceptance criteria and what is out of scope. For a new screen or changed flow,
the lead also passes the `designer` its references.

Mixing tools is encouraged: a diff written in Codex gets its fresh-context
review in Claude Code, and the reverse. The review worker provides a bounded
subscription-backed bridge when a manual tool switch is unnecessary.

### Which tool for what

Different jobs for each tool, so they do not re-read and redo each other's work.
This covers interactive and review work; unattended routines are routed by area
in [routines.md](routines.md) (`docs/agents/routing.json`).

| Job | Tool | Why |
| --- | --- | --- |
| Plan, spec, orchestrate roles, feature implementation | Claude Code | Owns the branch and the role subagents |
| Fresh-context review of Claude's diff | Claude `code-reviewer` and `security-reviewer` in a fresh session; Codex read-only as an extra, advisory opinion | The fresh-context review gates the merge; a different model's view is useful but never counts as it |
| Fresh-context review of Codex's diff | Claude `code-reviewer` / `security-reviewer` | Same reason, reversed |
| Unattended routines, every area an agent may take | Claude cloud scheduled tasks (planned, not connected) | The factory's intended home; Codex builds only when the owner assigns it a task ([routines.md](routines.md)) |
| Needs Sentry, PostHog, Cloudflare or the owner's browser | Claude Code | Codex has none of these |
| Merge lanes by file group | See [workflow.md](workflow.md) → File groups | Agent-rules files merge on a security line; enforcement files are owner-merge |

Rules: one author per branch at a time; the author never counts its own review
as the fresh-context one; and a review request carries the handoff block, not the
author's conclusion, so the reviewer is not anchored on it.

**Automating the Codex review.** `pnpm agents:codex-review -- --task "..." --criteria "..."`
builds the handoff block from git and runs `codex exec` from a neutral runtime
directory. It pins the exact head in a detached checkout and passes a bounded,
host-collected diff to the reviewer because the checkout's shared git metadata
is outside the sandbox. The subprocess gets a temporary `CODEX_HOME` containing
only a copy of ChatGPT auth and a minimal config; it loads no user or project
MCP servers. Its strict, named read-only profile denies the host filesystem,
temporary directories, network and writes, and permits reads only from the
pinned checkout and neutral runtime directory (plus the Codex toolchain needed
to start the CLI; when that toolchain is under home, only its exact install
directory is readable). This prevents review instructions in a diff from using shell
access to read unrelated host files. `--post` still refuses to comment unless
the head is pushed, the PR's head SHA is the reviewed head (a mistyped PR number
cannot receive it), and the findings pass private-content, vault-path and
secret-shape checks. Those checks fail closed, so a finding that merely mentions
a word like "token" in a `token: value` form is also held back; read it and post
it by hand. It prints the findings; add `--post <pr>` to leave them as a PR
comment, and `--dry-run` to see the command and prompt. It is opt-in per PR
because it spends Codex tokens, and its comment is advisory: it never counts as the
fresh-context review and never gates a merge.
Running it (with `--post`) is the relay the section below describes for that one
review; other handoffs travel as a PR comment carrying the handoff block. There
is no live link between the tools: the script runs one review and exits.
The cross-family review of a `risk:high` PR by number uses
`node scripts/agents/codex-pr-review.mjs <pr> --model gpt-6-luna` instead, which posts nothing
([workflow.md](workflow.md) → Review layers).

The runner requires a ChatGPT CLI login and strips inherited API-key variables;
it refuses API-key login rather than enabling extra billing. Results must match
the review JSON schema. An incomplete review, requested changes, malformed
output or a failed CLI exits nonzero. Each attempt first invalidates the previous
local review receipt, so a failed retry cannot leave an earlier approval active.
Completed results are stored in the worktree's Git directory, outside commits.
An exclusive worktree lock prevents overlapping attempts, and a review in
progress cannot satisfy `--check`. If a runner crashes and leaves
`agent-review-receipt.json.lock` in that Git directory, confirm the runner has
stopped before removing the lock and retrying; there is no automatic takeover.

After pushing the reviewed head, run `pnpm agents:codex-review -- --check`.
This spends no model tokens. It requires a completed approval for the exact
head, base tip and merge-base, an integrated remote base, a clean worktree,
the current head verified on the remote, and a passing `verify:changed` receipt.
Any changed commit or base requires a new review. Check GitHub CI separately
before merging; a green advisory AI-review job does not establish that a review
completed. The local receipt is evidence from a trusted runner, not a signed
attestation or a server-enforced merge rule. Do not accept arbitrary uploaded
receipt files or comments as proof of independent review.

### Working with Codex on GitHub

Claude Code and Codex do not share hidden chat state. Automated review uses the
worker; other handoffs remain explicit and self-contained. If the two disagree, the
disagreement first names its evidence and the applicable rule; anything still
unresolved goes to the owner.

1. **Roles.** Claude builds: it owns feature implementation and fixes on its
   branches, attended or in the unattended routines under
   [routines.md](routines.md). Codex is an advisory second reviewer: it may review Claude's PRs
   on GitHub (not connected today) and audit code and apps, and builds only when the owner assigns it a
   task. In the review role a tool is read-only: it reports
   findings, does not edit, commit, push, merge or deploy, and writes no files,
   including `SESSION_LOG.md`. The tools may swap author and reviewer per task when
   the owner says so.
2. **Integration.** Both tools land work the same way (workflow.md → Merging
   into dev). The author never counts its own review as the fresh-context one.
3. **Promotion.** `promote-staging.yml` cuts `dev → staging` on the schedule in
   workflow.md → Staging and production; while that
   automation is on, agents never open or merge the staging PR by hand nor arm
   auto-merge (only when the owner turns it off or holds it and asks for a manual
   promotion does the release skill apply), and `staging → main`
   and production need the owner's explicit authorization each time.
4. **Review handoff.** Every request includes the block `pnpm agents:handoff`
   prints (`scripts/agents/review-handoff.mjs`), completed by the author:
   - the task and its acceptance criteria;
   - the branch or PR URL;
   - the exact head SHA and base SHA;
   - the changed files;
   - the test commands, their results and known limitations.
5. **Review.** The reviewer examines exactly that head and base and reports
   actionable findings ranked by severity with `file:line` citations. A review
   applies only to the SHAs it examined. After fixes, the author sends the new
   head SHA, the base SHA and the new test results for re-review.
6. **Session log.** `SESSION_LOG.md` is local and gitignored, so it does not
   synchronize separate cloud environments or machines. There the handoff block
   and the review travel as PR comments. The reviewer does not
   write to it, an exception that `AGENTS.md` states and that overrides the
   logging requirement there and in [workflow.md](workflow.md); the author records
   the review outcome in its own local log. Never commit the log to synchronize
   agents.
7. **Staging and production.** A review of a deployed environment identifies the
   deployed version, or says plainly that it cannot be verified.

**Configured is not verified.** The hooks in `.claude/settings.json` and
`.codex/config.toml` share scripts in `.claude/hooks/`. That shows they are
configured, not that each client loaded and executed them. Confirm enforcement
per client by triggering a blocked action in a safe context. Likewise, a workflow
file in `.github/workflows/` is not a required merge check until branch
protection or the ruleset lists it; check the ruleset, not the file.

If a reviewer cannot see a branch, run `git ls-remote origin <branch>` before
changing access settings: the branch may not have been pushed.

## Gates that do not depend on the author

| Gate | Where | Behaviour |
| --- | --- | --- |
| AI review | `scripts/agents/review-worker.mjs` | Advisory subscription-backed review comment on the exact head, with security review for high risk and factory-control changes. It does not merge and is not a required check. |
| API breaking changes | `.github/workflows/api-breaking-changes.yml`, `scripts/api/check-api-breaking.mjs` | Fails a PR into `dev` that removes a route or method, adds required input, or removes or retypes output. The `breaking-change` label accepts an intended break. |
| Rulesets drift | `.github/workflows/rulesets-drift.yml`, `scripts/guardrails/github-rulesets.mjs` | Fails when GitHub's branch rulesets differ from `infra/github/rulesets.json`. Runs on PRs into `dev`, `staging` and `main`, and weekly. |
| CodeQL | `.github/workflows/codeql.yml` | Static analysis of TypeScript and Python on PRs and `dev` pushes; results go to the Security tab. |
| Secret scan | `.github/workflows/secret-scan.yml` | gitleaks over only the commits a PR or `dev` push adds. |

**Review setup.** Sign the local Codex CLI into ChatGPT and authenticate `gh`;
scheduling, recovery and the legacy status-App mode are in
[review-worker.md](review-worker.md). The legacy API workflow is disabled, and
a key alone cannot enable it: it needs a separately approved positive API
budget.

**Limits.** The reviewer sees the diff and the `AGENTS.md` rules, not the running
system, and it can be wrong; treat findings as claims to check. The breaking
check reads the OpenAPI spec only (removed or changed routes, inputs and
outputs), not behaviour behind the same schema, and is not the full oasdiff
rule set. `infra/github/rulesets.json` lists the checks GitHub requires; the
worker's statuses are not among them. Refresh the snapshot after changing a
ruleset.

## Changing a role

Keep each agent file under 40 lines with an explicit tool list.
`scripts/guardrails/agent-roles.test.mjs` checks the set of roles, the
frontmatter, that read-only roles have no edit tools, and that every path an
agent names exists.
