# The software factory

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-19

How agent work in this repository is defined, run, measured and improved. Each
layer is a file or a command in this repository, so the factory itself is
versioned, reviewed and testable like any other code.

The repository is an AI-native software factory (owner, 21 Nov 2026): agents
(Claude Code and Codex) automate the whole development process through the
merge into `dev`. Staging promotion is automatic; the owner's first approval is
production, and the owner also keeps `main`, releases, secrets, money and
deletions ([workflow.md](workflow.md) → Merging into dev). The scheduled
routines are planned, not connected ([routines.md](routines.md)); they are meant
to run as Claude cloud scheduled tasks on the owner's subscription, with
execution at $0 extra spending, no API keys in repository secrets and usage
credits off.

## On one page

```mermaid
flowchart LR
  I[Issue or owner request] --> C[Context: AGENTS.md + nested briefing]
  C --> B[Builder in its own worktree]
  B -->|hooks: blocked git, protected files, failure budget| B
  B --> P[PR into dev, marked ready]
  P --> R[Fresh-context review + security-reviewer pass]
  R -->|finding| B
  R -->|clean| G[review-gate.mjs: Security review line on risk:high and agent-rules PRs]
  G -->|enforcement files: hooks, settings, .github, package.json, scripts/agents| OM[Owner merges]
  G -->|everything else| Q[Merge queue: full CI on dev + PR]
  OM --> Q
  Q -->|red| B
  Q -->|green| D[dev]
  D --> S[staging, promoted on a schedule]
  S --> O{Owner approves}
  O --> Prod[production]
  D --> M[Measure: agents:flow, agents:delivery]
  M --> F[factory-improve: one repeated failure becomes one rule or check]
  F --> C
```

Three ideas carry the whole design:

1. **Context is a budget.** Every session loads the root `AGENTS.md`; a
   directory's `AGENTS.md` loads only when work touches it, and stays a short
   briefing with detail in a reference doc
   (`scripts/guardrails/context-budget.test.mjs` enforces the size).
2. **Checks beat instructions.** A rule that matters becomes a hook, a
   guardrail test or a CI gate, because prose can be skipped and a check
   cannot.
3. **The owner holds the irreversible doors.** Agents automate everything up
   to `dev` except changes to enforcement files, which the owner merges;
   production, secrets, money and deletions stay with the owner.

## Layers

| Layer | What it is here | Where |
| --- | --- | --- |
| Definition | Rules, role agents (with their models), skills, hooks, mirrored for Codex | `AGENTS.md`, `.claude/agents/`, `.claude/skills/`, `.claude/settings.json`, `.codex/config.toml` |
| Intake | GitHub issues with `ready-for-agent` and one `area:` label, claimed with a lock ref; sources and trust rule in [Intake](#intake) | [triage-labels.md](triage-labels.md), `scripts/agents/claim-issue.mjs` |
| Orchestration | Stage skills (triage → spec → implement → review → verify → ship) and role briefs | [roles.md](roles.md), `team-roles`, `commit`, `release` skills, `verify:changed` + Stop hook |
| Compute | Local worktrees, the agent devcontainer, cloud routines | [workflow.md](workflow.md), [routines.md](routines.md), `.devcontainer/` |
| Routing | Which agent and model takes which area. Unmeasured: `routing.json` holds the owner's preferences, not data (#3275) | [routines.md](routines.md) → routing, `docs/agents/routing.json` |
| Data | Session transcripts both tools already keep on this machine | `pnpm agents:sessions` |
| Metrics | Changes merged, reverts, lead time, tokens and human prompts per change; merge into `dev` → live on production, releases per week, failed deploys | `pnpm agents:flow`, `pnpm agents:delivery`, `pnpm agents:report`; weekly record with CI and review numbers: [factory-scorecard.md](factory-scorecard.md) |
| Scoring | LLM-as-judge verdicts on sampled past sessions, one rubric per scorer | `pnpm agents:score`, `scripts/agents/scorers/*.md` |
| Skill evals | Does each skill fire on the prompts it should, and not on near-misses | `pnpm agents:skill-evals` |
| Benchmarks | 25 fixed tasks graded by hidden tests, per agent and model | [benchmarks/](benchmarks/README.md) |
| Self-improvement | Repeated failures become one reviewed change to the factory | `pnpm agents:improve`, `factory-improve` skill |

## Intake

Work enters the factory from three sources:

| Source | How it becomes work |
| --- | --- |
| `ready-for-agent` issues | The owner labels an issue; the next run builds it |
| Roadmap docs | The factory files an issue for the next roadmap slice and labels it `ready-for-agent` itself |
| Failures and alerts | The staging smoke test, a red CI run on `dev`, Sentry errors on production and staging, and security alerts; the factory files an issue and labels it `ready-for-agent` itself |

The trust rule (who may label, the pinned issue body, structured self-filed
issues), the work order and the roadmap order are in
[routines.md](routines.md) → Where the factory runs.

**Overage.** Pay-as-you-go usage credits stay off. When the Claude allowance
runs out, the factory stops until it resets. Never add `ANTHROPIC_API_KEY` or
`OPENAI_API_KEY` to repository secrets.

The `factory-run` skill runs one pass of this: intake → claim → route → build
→ commit → merge → notify.

## Local reporting and judge inputs

The flow report reads repository transcripts from the workstation and computes
its metrics locally. The delivery report uses Git history and GitHub release and
workflow metadata. The score report reads stored verdicts. Transcript content
stays on the workstation during these report commands.

`scripts/agents/sessions.mjs` reads transcripts from:

- Claude Code at `~/.claude/projects/<repo path slug>*/*.jsonl`, including
  worktrees and subagents.
- Codex under `$CODEX_HOME`, `~/.codex/sessions/` and, in WSL, the desktop
  app's `/mnt/c/Users/*/.codex/sessions/`.

Generating a new verdict with `pnpm agents:score run` sends a bounded digest
to the selected judge command. With the configured Claude Code or Codex judge,
its model provider receives that input. A digest can contain human prompts,
shell commands, file paths and final replies. Treat it as session data when
deciding which provider may receive it. The `--dry-run` option lists work
without invoking a judge. See the [session digest](../../scripts/agents/sessions.mjs)
and [scoring command](../../scripts/agents/score-sessions.mjs).

By default, verdicts go to `~/.cache/grenmet-factory/scores.jsonl` and skill-evaluation
results go to `~/.cache/grenmet-skill-evals/results.jsonl`. Verdict records
can include evidence or suggestions based on session content. The repository
keeps derived numbers and paraphrased lessons. Vendor-hosted sessions stay with
their vendor and are outside the local transcript totals. Their PRs and run
records still count where those sources are used.

## Measures

`pnpm agents:flow --days 14` counts a **change** as one merge (or direct
commit) on `origin/dev`'s first-parent history: each merged PR is one merge
commit, and older history also holds branches merged locally and direct
commits. It reports:

- changes merged, reverts and revert rate;
- lead time from a branch's first commit to its merge;
- per merged change: agent tokens, human prompts and active agent hours (window
  totals divided by changes), plus a weekly trend and tokens by model.

Tokens are the cost unit because runs use plan allowances; the benchmark
reports API-equivalent dollars where the CLI provides them. Per-change
attribution follows the branch a session recorded, so work done on `dev` itself
shows in the totals but not against a branch.

`node scripts/agents/factory-week.mjs [--since YYYY-MM-DD] [--write]` is the
weekly, per pull request view: it reads the run record `land-flow.mjs` posts on
each merged PR (tokens and model per role when the orchestrator supplied them,
review rounds, CI rounds, wall time, browser check) and reverts, and prints cost
per merged PR, first-pass review rate, CI rounds, revert rate and browser-check
share. PRs without a record are counted as such, never as zero. `--write` keeps
the report in `docs/agents/factory-reports/<week>.md` ([run-records.md](run-records.md)).

`pnpm agents:delivery --days 30` picks up where `agents:flow` stops: for each
production release it counts the pull requests merged into `dev` since the
previous release tag and reports how long they took from merge to live on
production (the `pipeline-prod.yml` finish time), plus publish → live, releases
per week, failed or cancelled production deploys, and follow-up releases within
a day (a rough sign of a fix-up; planned back-to-back releases count too).
A change is any pull request merge between two release tags, so a hotfix merged
straight into `staging` or `main` counts too; promotion merges from `dev`,
`staging` or `main` do not. A re-run deploy uses the latest run's finish time.
It reads `gh release list`, `gh run list` and git tags, and runs
`git fetch --tags` first.

## Scorers

A scorer is a Markdown file in `scripts/agents/scorers/` with `name`,
`description`, `sample` (share of sessions to judge, 0–1) and `min_tools`
(skip smaller sessions), then a rubric with **Pass**, **Fail** and
**Not applicable** rules. Editing a rubric gives it a new version, so old
verdicts never mix with new ones. To add one, copy an existing file, keep the
three rules concrete, and run `node --test scripts/agents/score-sessions.test.mjs`.

```bash
pnpm agents:score run --days 7 --limit 10      # sample and judge (Haiku by default)
pnpm agents:score run --dry-run                # list what would be judged
pnpm agents:score report --days 30             # pass rate per scorer and week
```

The built-in judges use a temporary empty working directory and scrub API
keys from the environment. The Claude command disables tools, provides an
empty MCP configuration, skips normal setting sources and disables session
persistence. The Codex command requests an ephemeral, read-only session.
Codex can still read its normal local configuration.

If Claude reports `Failed to authenticate`, log the WSL CLI in again with
`claude auth login`. `CLAUDE_BIN` overrides the binary.

## The weekly loop

Once a week, in an attended session:

1. Run the `factory-improve` skill (`/factory-improve`). It reads flow and
   stored verdicts with `agents:score report`, then uses `pnpm agents:improve`
   to group failing verdicts, skill-trigger misses and open friction issues
   that repeat at least three times.
2. It picks the top problem with a cause in the repository and makes one small
   change to a skill, an `AGENTS.md` rule, a scorer or a check, with a
   regression case.
3. Agents implement changes to skills, role briefs, `docs/agents`, guardrail
   tests and the root `AGENTS.md` and merge them under the agent-rules lane
   ([workflow.md](workflow.md) → File groups). Enforcement-file changes go to
   the owner as a proposal.
4. Next week's `agents:score report` shows whether that scorer's pass rate
   moved.

Benchmarks and skill evals require approval for extra API spending; rerun them when a model, skill or
`AGENTS.md` changes a lot, then `pnpm agents:routing write` to refresh routing.

Scorer, benchmark and skill-eval runs that incur charges need owner approval.

## Follow-ups

Not built yet; each needs its own change:

- Have the owner subscribe to the `factory-landed` issue (#2663, "Factory landed
  alerts") in the GitHub mobile app. The issue exists; the phone alerts fall back to it.
- Connect the Claude cloud scheduled tasks from the prompts in
  [routines.md](routines.md) (nightly intake, daily signal sweep, red-`dev`
  trigger); until then no routine runs.
- Connect the Codex GitHub app to this repository (today `@codex review` answers
  "create a Codex account and connect to github", #1991) and confirm its review
  comment names the head commit. Then the agent-rules lane can go back to two
  reviewers.
- Find out why new pull requests are born as drafts (#1990): nothing in the
  repository passes `--draft`, so it looks like a repository or account default
  only the owner can see. `gh pr ready` is the workaround, and a cloud sandbox
  cannot run it.
- `scripts/agents/routing.mjs` still answers "risk:high needs a human" for
  issue routing and keeps `area:infra` and `area:security` human only; decide
  whether those follow the new merge rule.
- A distinct bot identity for the factory (a GitHub App or machine account)
  that applies `ready-for-agent` to the issues it files, so the label author
  tells owner labels from factory labels, and a machine check of that author
  (today it is a step in the routine prompt and the owner's account does both).
- Record the issue-body hash in `scripts/agents/claim-issue.mjs` itself
  instead of a skill step.
- Make the security review a required GitHub status from a pinned App, so the
  agent-rules lane does not rest on the agent's own statement.
- The vendored `to-prd`, `to-issues` and `implement` skills cannot be edited
  here (see [skill-standard.md](skill-standard.md)); the label trust rule and
  the heavy-command rule for them live in [triage-labels.md](triage-labels.md)
  and [tool-usage.md](tool-usage.md).

## Hook and review gaps still open

Known ways around `.claude/hooks/block-dangerous-git.mjs` and the review
lane, left after the 21 Nov 2026 security review. File them as one issue;
GitHub's branch rulesets are the backstop meanwhile.

- **Wrappers with options.** `env`, `timeout` and `sudo` are looked through,
  but their option values are not parsed (`env -u X`, `timeout -s KILL 5`,
  `sudo -u someone`), so a value could be read as the command or the command
  missed.
- **Shell options and inputs.** `bash -O <opt> -c`, here-strings
  (`bash <<< "git push origin dev"`) and text piped into a shell
  (`echo "git push origin dev" | bash`) are not read as commands.
- **Commands built at run time.** `$(echo git) push origin dev`, `"$G" push`
  and similar names a variable or substitution produces are not recognised as
  git or gh.
- **Self-attested review lines.** The `Security review` line on an agent-rules
  PR is written by the agent itself; the hook checks its shape and sha, not that
  a review happened, and an agent could write a line it did not earn and
  merge the lane, which the owner opened to agents on 3 Dec 2026. The fix is the
  owner's: make the review a required GitHub status from a pinned App so the
  line stops being a claim.
- **Rulesets not re-verified.** The protections the factory relies on
  (required CI on `dev`, `staging` and `main` protected, no bypass actors) are
  read from the committed snapshot `infra/github/rulesets.json`; nobody has
  re-checked them against GitHub since these decisions. Run
  `pnpm guardrails:rulesets` and record the result.
