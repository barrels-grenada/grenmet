# How we work: Scrumban (Scrum cadence, Kanban flow), framework v2

**Status:** Active  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-14 (framework v2: Scrumban, one-week sprints from Sprint 3)  
**Started:** Monday 30 November 2026

This page is the one home of how the team plans, builds, reviews and releases.
We use **Scrumban**: the owner sees a Scrum cadence (one-week sprints, one
goal, planning, review, retrospective), and inside the sprint the agents work
as a Kanban flow (pull the next item when a slot frees, limit work in
progress, measure flow).
Other documents link here instead of repeating it. The merge procedure is in
[agents/workflow.md](agents/workflow.md), the release steps in
[operations/release-runbook.md](operations/release-runbook.md) and the label
list in [agents/triage-labels.md](agents/triage-labels.md). If a rule here
changes, update this page in the same pull request.

Pricing, client plans and business strategy are not kept in this public
repository.

## Roles

| Role | Who | Decides |
| --- | --- | --- |
| Product Owner | The owner | The product goal, the order of the backlog, acceptance at review and production approval. Everything below production is delegated. |
| Scrum Master | The factory lead session | Runs the events, keeps the Factory Board, runs the daily intake sweep and protects the sprint goal. |
| Developers | Up to 6 builders (Claude Code; Codex only when the owner assigns it a task) | One issue each, at most 2 open pull requests per issue, at most 3 heavy jobs at once on the machine. |
| Reviewers | A fresh-context `security-reviewer` on every pull request, plus a `code-reviewer` | Whether a pull request has an open blocking finding. Codex is advisory only and never counts as the review. CodeRabbit was retired on 10 December 2026. |

## Product goal

> Bookings and Events earn their first paying customers, and every live
> product stays safe.

Bookings is paused (backlog review, 13 Dec 2026): it gets safety fixes only
until the owner restarts it, so Events carries the revenue half of the goal.

Other products get safety and bug fixes only until a pilot pays. When two
items compete, safety (monitoring, backups, security, a green release
pipeline) comes first.

## Sprints

- Sprints are **one week**, Monday to Sunday (owner, 14 December 2026). Sprint 2
  closed early on Monday 14 December. Sprint 3 runs Tuesday 15 to Sunday
  20 December (planning is a one-off on Tuesday 15 December), then Sprint 4
  21 to 27 December, Sprint 5 28 December to 3 January and Sprint 6 4 to
  10 January. Their records are below.
- **Bookings is paused** (13 December backlog review) except safety fixes.
- A sprint is never extended. Unfinished work carries over openly: it is named
  at the review and goes back to the backlog in order.
- The **sprint goal** is one sentence about one product outcome. About 70% of
  capacity serves it; about 30% goes to safety, bugs and factory work.
- **Capacity cap** (from Sprint 3): capacity counts only sized issues in the
  sprint milestone. Each issue is weighted by its size: `size:S` = 1,
  `size:M` = 2, `size:L` = 4. An L is split before it is pulled. Tracking
  issues and owner jobs are not counted. The cap is last sprint's done weight
  minus 10%. Counting every closed issue is not used: it mixes one-line chores
  with epics, so Sprint 2's 212 closures would allow about 190 issues, which
  means nothing.
- **Owner work is reported apart.** The sprint is reported as two numbers:
  agent work done (weight) and owner jobs done (count). Each owner job carries
  a date, in one of the owner's two daily slots.
- The goal is protected. A new request goes to the backlog unless production
  is broken, data is at risk, or the owner says so.

## Events

| When | Event | What happens |
| --- | --- | --- |
| Monday, 09:00 | Planning | The owner sets the goal, the ordered milestone and the owner jobs. The Scrum Master brings the capacity number. |
| Every day | Daily | The Scrum Master updates the Factory Board (done, next, blocked). The owner has slots at 09:30 and 21:00. |
| Thursday, and every day | Refinement | Thursday: split, size and clarify the next items. Daily intake sweep: every new issue gets a type, one area, a size S, M or L, and a sprint or a horizon within 24 hours. |
| Every Sunday, 15:00 | Review | Always held. Shows what is done against the goal. The owner accepts or rejects each item. The output is one comment on the sprint tracking issue. If the owner misses it, they reply on the board by Monday 09:00 and the sprint still closes. |
| Right after the review | Retrospective | At most 2 changes to how we work, each filed as an issue and done next sprint. |

## Flow inside the sprint (Kanban)

Agents do not wait for sprint boundaries. When a slot frees, the next builder
pulls the item at the top of the ordered sprint backlog. When the sprint
backlog is empty, anything inside the sprint goal can be pulled mid-sprint once
it is `ready-for-agent` (and not opened by an outsider);
anything outside the goal waits for planning.

**Board states**, mapped to what already exists (no new automation):

| State | Where it shows |
| --- | --- |
| Ready | Issue in the sprint milestone with `ready-for-agent` |
| Building | `agent-claimed` on the issue, or a draft or open task pull request |
| In review | Pull request open, CI running or review in progress |
| Landing | CI green and review clean; the agent runs the merge procedure in [agents/workflow.md](agents/workflow.md) |
| Done | Merged into `dev` and the issue closed with evidence |
| Blocked on owner | `ready-for-human`, or a pull request left unmerged with the blocker named |

**Work-in-progress limits** (policy, applied by the Scrum Master):

- At most 6 builders at once, one issue each.
- At most 3 heavy jobs at once on the machine.
- At most 2 open pull requests per issue.
- When open agent pull requests exceed 15, builders stop starting new items
  and land or review first: stop starting, start finishing.

**Measures** replace velocity: **done weight** (the size weights of the sized
issues finished in a sprint, owner jobs excluded) and **cycle time** (from
ready to merged). Done weight sets the capacity cap. Owner jobs done are
counted and reported separately.

**Product bets.** Each Bookings or Events bet gets a fixed time budget, called
its appetite (borrowed from Shape Up), set at planning. If a bet overruns,
cut scope; do not extend the time.

## The board and the backlog

- Open issues are the Product Backlog. The **Factory Board** is the live view
  of the current sprint.
- **Milestones are sprints only** (`Sprint 3`, `Sprint 4`, ...), due on
  the sprint's last Sunday. The order of work lives only in the milestone order. The
  `lane:*` labels and the plan-issue lanes are retired.
- Work not in a sprint carries a horizon label: `horizon:next` (the next sprint
  or two) or `horizon:later` (not scheduled). A new issue gets a milestone or
  a horizon within 24 hours.
- Sprint work first: builders and factory routines take the current sprint's
  issues before anything else (outside it only for an `incident`, or when the
  owner names the issue). `scripts/agents/pick-issue.mjs` orders the queue and
  `scripts/agents/sprint-share.mjs` reports the sprint share for the review.

| Class | Label | Meaning | Who picks it |
| --- | --- | --- | --- |
| Ready | `ready-for-agent` | Meets the Definition of Ready | Builders and factory routines |
| Needs shaping | `needs-shaping` | Wanted, but missing part of Ready; a comment lists what | Refinement |
| Needs the owner | `ready-for-human` | A decision, credential, console action, money or client conversation | The owner |
| Epic | `tracking` | A parent whose work is in its sub-issues | Nobody builds it directly |
| Idea | `idea` | A possibility with no commitment; no milestone | Nobody until refinement promotes it |
| Not yet triaged | `needs-triage`, `needs-info` | New from an outsider, or waiting on its reporter | The owner only |

### Definition of Ready

An issue is ready when it has:

1. a **type** (bug, enhancement, safety or factory) and **one area** label;
2. a **size** (S, M or L; bigger is split first);
3. an **acceptance check** someone can run or read;
4. a **why**: who it is for, or the problem it solves;
5. **where it lives**: the app or module, its parent epic, and any decision
   record or document to read;
6. **no open owner decision, money or secret** blocks it.

Agents may mark an issue `ready-for-agent` when it is inside the sprint goal.
Anything outside the goal needs the owner at planning. An issue opened by an
outsider is promoted by the owner alone. Who may apply the label, and from
which sources, is in [agents/triage-labels.md](agents/triage-labels.md).

### Intake

- New ideas and follow-ups an agent finds are filed as `idea` or
  `needs-shaping`, never straight to ready unless they are inside the sprint
  goal and meet Ready.
- Friction, red CI, alerts and roadmap items an agent hit itself keep their
  own path: the `file-friction` skill.
- A tiny finding inside files the task already touches is fixed in the same
  pull request; otherwise it is filed.
- Work that spans several pull requests gets an execution plan in
  `docs/exec-plans/` and an epic with sub-issues.

## Definition of Done

An item is done only when all of these are true:

1. It is **merged into `dev`**, and the acceptance check is met. A test failed
   before the change and passes after it; a docs-only or configuration change
   says what was checked instead.
2. **CI is green** on the pull request's head.
3. **Review is clean:** a fresh-context review has no open blocking finding,
   and a `security-reviewer` pass on every pull request found nothing open
   (the record formats are in [agents/workflow.md](agents/workflow.md)).
4. **Docs are true:** any document the change makes wrong is fixed in the same
   pull request, and an API change has a regenerated `openapi.json`, client
   and route list.
5. **The issue is closed with evidence:** `Evidence: <run url | sha | endpoint
   | screenshot>`, checked in that session. Known limits are written in the
   pull request or the issue.

"Verified on staging" comes automatically from the nightly staging journeys
(`staging-smoke.yml`); nobody ticks it by hand. A manual owner check on staging
is needed only for a visible design change, which carries the
`needs-owner-review` label.

## Release

Unchanged by the framework. The owner's approval is needed from production
onward.

| Time (Grenada) | Step | Who |
| --- | --- | --- |
| Weekdays, hourly at :17 from 08:17 to 17:17 | `dev → staging` cut, automatic; a dropped slot is covered by the next hour. Skipped when `dev` equals `staging` or a staging deploy is running. | `promote-staging.yml` |
| After each cut | Staging smoke and journeys on that exact commit | `staging-smoke.yml` |
| Nightly from 21:00 | Go or no-go, then production | The owner decides; the Scrum Master prepares the notes |

Rules:

1. While `PROMOTE_STAGING_ENABLED` is `true` (on since 2 December 2026),
   agents never open, merge or arm auto-merge on the staging pull request.
   Merges into `dev` carry on at any time. The owner can pause the automatic
   cut with the `PROMOTE_STAGING_HOLD` repository variable. Details:
   [operations/staging-promotion-automation.md](operations/staging-promotion-automation.md).
2. Production takes what is on staging, never anything newer.
3. **Skip, never force.** No release when staging has nothing new, or the
   smoke or journeys run is red or aborted. There is no override (owner
   decision, 9 December 2026): fix and re-run on the same commit.
4. A contract migration that deletes or renames data goes out only on a night
   the owner explicitly approves, after the backup gate passes.
5. A hotfix can go out at any time through the same staging step.
6. **Versions:** the Draft Release workflow picks the next patch number
   (`v1.18.0` becomes `v1.18.1`). A minor or major release is chosen by the
   owner, who passes the tag by hand (`gh workflow run draft-release.yml
   -f tag=v1.19.0`). The steps are in
   [operations/release-runbook.md](operations/release-runbook.md).

The owner can also call an extra release at any time; it follows the same
gates (runbook).

## Sprint 1 (30 November to 6 December 2026)

**Goal:** production is safe to run: monitoring on, a tested backup restore,
the bot check on public forms, the pre-migration backup gate enforced and
staging smoke green. The items are in the `Sprint 1` milestone. The owner
called `v1.15.0` on request; it was published on 30 November and was the first
production release through the enforced backup gate and the bot check.

## Sprint 2 record (7 to 14 December 2026)

Sprint 2 started on 7 December 2026 and closed early on Monday 14 December;
framework v2 starts its one-week rhythm with Sprint 3 on 15 December. It covered the safety backlog, the first full refinement of all
open issues (9 December), the daily release train and the factory flow, where
agents merge into `dev` and the owner approves production. The final numbers
(done weight, owner jobs done, carried over) are recorded as a comment on the sprint
tracking issue at its close on 14 December, and the capacity cap for
Sprint 3 is taken from them.
