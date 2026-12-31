# Factory scorecard

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-31

The weekly record of whether the factory is improving. It is the "Measure"
step of the `factory-improve` skill, printed as one block: `pnpm agents:flow`
and `pnpm agents:delivery` (see [factory.md](factory.md) → Measures) plus the
CI and review numbers they do not cover (`scripts/agents/flow-ci.mjs`).

## Run it

```bash
node scripts/agents/factory-scorecard.mjs                       # last full ISO week, Monday to Sunday UTC
node scripts/agents/factory-scorecard.mjs --since 2026-12-14 --until 2026-12-20
node scripts/agents/flow-ci.mjs --since 2026-12-14 --until 2026-12-20 --format json   # CI and review only
```

Read-only: `git`, `gh` (REST and read-only GraphQL) and local session
transcripts. It costs nothing and needs `gh auth login`. A call that fails is
reported as `unknown`, never as zero. Flow and delivery only take a trailing
`--days` window, so they cover the start of the window up to now: run the
scorecard on the Monday after the week, and read the last week row of the flow
table. The CI and review section covers exactly `--since` to `--until`.

## What the CI and review numbers mean

| Number | Meaning | Why it matters |
| --- | --- | --- |
| PRs merged into dev (sample) | Merged PRs with base `dev` in the window; the denominator for the review and rework rows | A rate on 5 PRs is noise |
| First-try CI pass rate | Of merged PRs whose first commit had a completed `CI` run, the share whose first attempt of the first run succeeded. Re-runs do not count; PRs with no `CI` run on that commit (path-filtered) are listed as "not evaluated" | The cleanest sign that agents run the checks before pushing. Falling means more CI round trips |
| Merge queue runs | `CI` runs on `merge_group`, success and failure | A failure here is a PR that passed alone and broke in combination |
| PRs removed from merge queue | `RemovedFromMergeQueueEvent` in the window, by reason (the normal `merged` exit is not counted) | `merge_conflict` means PRs touching the same files; `failed_checks` means the queue run failed |
| Security review line (share of merged PRs) | Share of merged PRs whose body has the line `Security review: no open findings` | Every PR needs a clean `security-reviewer` pass, but the body line is required only on `risk:high` and agent-rules PRs (`docs/agents` changes count as agent-rules). This is the share of all merged PRs carrying it, not a compliance rate: watch the trend, not 100% |
| Rework | Share of merged PRs with more than one commit dated after the PR was marked ready (or opened, if never draft) | A proxy for review findings and CI fixes. Commit dates, not push times: a rebase can hide or inflate it |
| Dev CI runs failed on push | `CI` runs on `dev` push that failed | Dev broken means the next merge waits; it should be 0 |
| Open PRs and issues at window end | Opened on or before `--until`, minus closed on or before it | Backlog size. Growing PRs mean review is the bottleneck; growing issues mean intake outruns the factory |

Reverts, lead time and tokens per change come from flow; merge to live time,
releases and failed deploys come from delivery. Meanings: [factory.md](factory.md)
→ Measures. Per pull request review rounds and cost come from
`factory-week.mjs` ([run-records.md](run-records.md)).

## How to read a trend

- Compare the same row week over week, never one week to a target. Two weeks of
  movement in the same direction is a trend; one week is weather.
- Read the counts beside the rates. 66% of 274 and 66% of 12 are different facts.
- A better first-try CI rate with more rework means checks moved earlier but
  review is catching more; look at the PRs, not the totals.
- Pick the worst moving row and take it to the `factory-improve` skill as the
  problem to fix: one row, one change, then see whether the next row moves.
- Known blind spots: the first-try row skips PRs with no `CI` run; GraphQL
  search returns at most 1000 PRs; a week still running (the current one) is
  partial.

## Weekly record

Append the markdown that `factory-scorecard.mjs` prints below, newest last.
Keep the numbers; drop sections that failed only if you note why.

### Factory scorecard 2026-12-14..2026-12-20

First run, taken on Saturday 2026-12-19, so the week is partial (flow and
delivery cover the last 6 days).

#### Flow

```text
Last 6 days on origin/dev: 349 changes merged (349 via PR), 0 reverts (0.0%)
Lead time, first commit → merged: median 1.0 h, p90 9.1 h
Agent sessions: 20, 3.47B tokens, 746 human prompts, 94.4 active hours
Per merged change: 9.9M tokens, 2.1 human prompts, 0.3 agent hours

Week       changes  reverts  sessions  tokens/change  prompts/change
2026-W50       10        0         0             0k             0.0
2026-W51      339        0        20          10.2M             2.2
```

#### Delivery

```text
Last 6 days: 3 production releases (3.5 per week)
Merge into dev → live on production: median 43.6 h, slowest 10% 3.5 d
Failed or cancelled production deploys: 1; no deploy run found: 0; follow-up release within a day: 1
```

#### CI and review

| Measure | Value |
| --- | --- |
| PRs merged into dev (sample for the rows below) | 343 |
| First-try CI pass rate | 66% (182/274; 69 not evaluated) |
| Merge queue runs, success | 213 |
| Merge queue runs, failure | 30 |
| PRs removed from merge queue | 62 |
| Removed by reason | failed_checks: 45, invalid_merge_commit: 5, merge_conflict: 12 |
| Security review line (share of merged PRs) | 77% (264/343) |
| Rework (more than one commit after ready) | 36% (123/343) |
| Dev CI runs failed on push | 0 |
| Open PRs at window end | 38 |
| Open issues at window end | 214 |

### Factory scorecard 2026-12-21..2026-12-27

Taken on Wednesday 2026-12-30, so flow and delivery cover the last 10 days up
to that day, not only the week. The token split by agent is left out, as in the
first record.

#### Flow

```text
Last 10 days on origin/dev: 511 changes merged (511 via PR), 0 reverts (0.0%)
Lead time, first commit → merged: median 2.3 h, p90 24.3 h
Agent sessions: 80, 7.41B tokens, 632 human prompts, 167.3 active hours
Per merged change: 14.5M tokens, 1.2 human prompts, 0.3 agent hours

Week       changes  reverts  sessions  tokens/change  prompts/change
2026-W51       15        0         0             0k             0.0
2026-W52      423        0        27          16.2M             1.1
2026-W53       73        0        53           7.6M             2.3
```

#### Delivery

```text
Last 10 days: 6 production releases (4.2 per week)
Merge into dev → live on production: median 19.1 h, slowest 10% 2.3 d
Failed or cancelled production deploys: 0; no deploy run found: 0; follow-up release within a day: 2

Release   changes  merge→live median  slowest   publish→live  deploy
v1.28.1       139             14.3 h    46.7 h         0.3 h  success
v1.29.0       208             46.3 h     2.7 d         0.3 h  success
v1.30.0        54             14.0 h    33.2 h         0.3 h  success (follow-up next day)
v1.31.0        45             17.1 h    21.2 h         0.4 h  success
v1.32.0        24             13.4 h    27.0 h         0.3 h  success (follow-up next day)
v1.33.0        24             17.7 h    19.6 h         0.5 h  success
```

#### CI and review

| Measure | Value |
| --- | --- |
| PRs merged into dev (sample for the rows below) | 445 |
| First-try CI pass rate | 75% (219/292; 153 not evaluated) |
| Merge queue runs, success | 188 |
| Merge queue runs, failure | 8 |
| PRs removed from merge queue | 31 |
| Removed by reason | already_merged: 1, failed_checks: 19, invalid_merge_commit: 4, manual: 1, merge_conflict: 6 |
| Security review line (share of merged PRs) | 85% (377/445) |
| Rework (more than one commit after ready) | 34% (151/445) |
| Dev CI runs failed on push | 0 |
| Open PRs at window end | 31 |
| Open issues at window end | 117 |
