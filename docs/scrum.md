# How we work: Scrum (operating model v3)

**Status:** Active
**Owner:** Barrels Grenada engineering
**Last updated:** 2026-12-28 (product goal and release groups for 2027. Operating model v3 follows Kenneth Rubin's *Essential Scrum*.)
**Started:** Monday 30 November 2026

This page is the one home of how the team plans, builds, reviews and releases.
Chapter numbers ("Ch 7") refer to *Essential Scrum*. The merge procedure is in
[agents/workflow.md](agents/workflow.md), the release steps in
[operations/release-runbook.md](operations/release-runbook.md) and the label
list in [agents/triage-labels.md](agents/triage-labels.md). If a rule here
changes, update this page in the same pull request.

Pricing, client plans and business strategy are not kept in this public
repository.

## Product vision (Ch 17)

> **Barrels Grenada: technology built in Grenada where people, businesses and
> technology work better together. One ecosystem, built for possibility.**

- **One product:** the Barrels platform. Every app (Events, HR, Bookings,
  Shop Keeper and the rest) is a feature area of that product, not its own
  product, so there is one Product Backlog and one priority order (Ch 2-3).
- **Product goal** (owner, 28 December 2026): by the end of June 2027, the Met
  Office and three airport teams do their daily work in the system. The backlog
  is ordered against it. The half-year review sets the next product goal.
- **GAA and GMS work comes first** (owner, 23 December 2026): the Met Office,
  then the airport teams, then aviation partners, then Barrels products. Shared
  platform work serves the slice that needs it. Live apps get bug and safety
  fixes from the reserve.
- **Babydoll Beauty Bar relaunches on Barrels Bookings after the GAA and GMS
  work.** The relaunch date is open. Bookings opens to businesses with the relaunch.

### Replaces (Ch 16-17: one vision, one order)

The 23 and 28 December decisions set the current order. Earlier changes are recorded here.

| Date | Earlier decision | Replacement at the time |
| --- | --- | --- |
| 24 November 2026 | Bookings leads the roadmap | Shared platform first; Bookings is the proving app |
| 10 December 2026 | Bookings first until 20 December; Bookings opens to businesses on 20 December | Bookings opens to businesses with the Babydoll relaunch, Sprint 7 (11–17 January 2027) or later |
| 12 December 2026 | Harness (factory) work only | Factory track is a fixed 20% of every sprint |
| 14 December 2026 (earlier the same day) | HR is the proving app | Bookings with Babydoll is the proving app; HR moves to R2 |
| 23 December 2026 | Bookings is the proving app and Babydoll relaunches in Sprint 7 or later | GAA and GMS work comes first. The Babydoll relaunch follows with no date. |
| 28 December 2026 | Release 1 (shared platform, ends 10 January) and Release 2 (apps on the platform) | One product goal, and three release groups after Sprint 9: February launch, Airport teams, Second half of 2027 |

### Contractor and live-client order

- **Janitor:** The GAA airport supervisor pilots the app in one terminal zone.
  Contractor office and multi-client work follow the pilot.
  [23 December Janitor decision](https://github.com/barrels-grenada/grenmet/issues/2926#issuecomment-7985867730).
- **Bus contractor:** in reserve, with no date.
- **Shop Keeper and Salesbus** (live clients): their Ready bugs and slices get
  priority right after the sprint goal, with a share of Sprints 4-6 alongside
  Janitor.

## Releases (Ch 18): fixed sprint, flexible scope

Every sprint ends in at least one release. Only the running sprint is a
commitment; the rest is a forecast that the owner re-orders at each Sunday
review.

| Group (GitHub milestone) | Sprints | Dates | Scope |
| --- | --- | --- | --- |
| Sprint 5 to Sprint 9 | 5-9 | 28 December 2026 to 31 January 2027 | The eRegister trial, the decision on eRegister as the first record, and a full practice day |
| **February launch** | 10-18 | 1 February to 4 April 2027 | The Met Office works in the system, and what the launch breaks is repaired |
| **Airport teams** | 19-31 | 5 April to 4 July 2027 | Inspections, work orders and request forms in daily use |
| **Second half of 2027** | 32-57 | 5 July 2027 to 2 January 2028 | A rough order, set again at the half-year review. Bookings restarts here if the factory checks pass |
| Later (not scheduled) | - | - | Kept, with no date. Work here can be swapped in if a goal falls away |

- An issue has one milestone. It moves from a group into a sprint at
  refinement, when it is Ready.
- **Finished work lands before new work starts**, switched off if nobody uses
  it yet, unless the new work serves the sprint goal.
- A missed goal takes the next catch-up week. The other goals keep their place.
- The [owner hardening checklist](https://github.com/barrels-grenada/grenmet/issues/2341)
  records the evidence for security controls and what is deferred.

## Roles (Ch 9-13)

| Role | Who | Does | Does not |
| --- | --- | --- | --- |
| Product Owner (Ch 9) | The owner | Vision, backlog order, approves the sprint goal, accepts stories at review, approves production | Assign tasks to agents mid-sprint |
| ScrumMaster (Ch 10) | The lead agent session | Runs the events, loads each sprint, guards the goal, removes impediments, keeps the backlog clean (duplicates, done issues, labels, horizons), reports. Automates everything up to staging. | Decide priorities |
| Development team (Ch 11) | Builders (Claude, Codex; owner, 22 Dec 2026), fresh-context `code-reviewer`, `security-reviewer` | Self-organise to the goal, swarm, meet the Definition of Done | Start work outside the sprint |
| Stakeholders | Clients of the live apps | Their needs reach the backlog through the Product Owner | — |

There are no managers (Ch 13): the owner's management role is the portfolio
and outside commitments (clients, money, servers).

## Sprints (Ch 4)

- One week, **Monday to Sunday**; the length never changes. Sprint 3 is the
  one exception (Tuesday 15 to Sunday 20 December 2026) and the last irregular
  sprint. Sprint 4 runs 21-27 December, Sprint 5 28 December-3 January,
  Sprint 6 4-10 January.
- **Milestones are sprints** (`Sprint 3`, `Sprint 4`, ...), due on the
  sprint's Sunday. Each sprint has one tracking issue holding its goal.
- **The sprint goal is a commitment** (Ch 19). When it is done early, agents
  keep pulling the next Ready story from the top of the backlog; velocity is
  measured, never used as a cap (Ch 7).
- **The goal is fixed once the sprint starts.** Scope may be negotiated; the
  goal may not change. If it becomes worthless (for example a production
  incident), the owner ends the sprint early and we re-plan.
- A sprint is never extended. Unfinished work is named at the review and goes
  back to the backlog in order.

## Requirements and the Product Backlog (Ch 5-6)

- **Levels:** epic (a `type:epic` tracking issue) → story (`type:story`, one
  pull-request-sized issue). Debt and factory work is `type:tech-debt`; bugs
  keep `bug`.
- **Every story has** an "As a … I want … so that …" line, acceptance criteria
  written as checks, and a named test. Technical stories still name who
  benefits ("so that builders stop waiting on flaky CI").
- **One backlog:** the open issues of this repository. Work not in a sprint
  carries `horizon:next` (the next sprint or two) or `horizon:later`. A new
  issue gets a sprint or a horizon within 24 hours.
- **DEEP** (Ch 6): detailed appropriately (the next two sprints are Ready,
  later items stay as epics), estimated, emergent, prioritised.
- **Refinement** (grooming) takes about 10% of capacity, every Wednesday:
  shape about 10 issues, split epics, estimate, close duplicates and
  already-done issues.

### Definition of Ready

A story is Ready when it has:

1. the story line and acceptance criteria as checks;
2. a `points:N` estimate of 5 or less (INVEST: independent, negotiable,
   valuable, estimable, small, testable);
3. its dependencies done, or in the same sprint;
4. no open owner question, money or secret blocking it;
5. the nested `AGENTS.md` to read named in the issue;
6. an expected size of at most 500 hand-written lines, tests and generated files
   apart. Expect more: split it, or say in the issue why it cannot be split.
   (Of 419 changes merged 22-29 December 2026, 19% of those up to 500 lines were
   changed again after being marked ready, against 54% of the larger ones.)

Only Ready stories enter a sprint. `ready-for-agent`, `needs-shaping`,
`ready-for-human` and `tracking` keep their meanings from
[agents/triage-labels.md](agents/triage-labels.md).

## Estimation, velocity and capacity (Ch 7-8)

- **Story points**, Fibonacci: `points:1`, `2`, `3`, `5`, `8`, `13`. They
  replace the S/M/L weights (until the factory scripts read points, `size:*`
  stays on issues as a rough guide). Reference stories: a one-file fix = 1; a
  route + client + UI slice = 5. **8 or more is split** before it is pulled;
  13 means "this is an epic".
- **Velocity is a range:** the average of the last three sprints, plus or
  minus the spread. Plan to the low end. It is never used to judge anyone.
- **Points count only for items that meet the Definition of Done** (no
  partial credit).
- **Calibration:** in Sprint 4 only 14 of the 54 issues finished had an estimate, so
  there is no measured velocity yet. Sprints 6 to 8 estimate every story and
  plan by the number of finished issues. Points set the plan from Sprint 9.
- **Every sprint is split:**
  - **70% sprint goal** (shared work);
  - **20% factory track** (debt, CI, tooling; `type:tech-debt`), every
    sprint, never skipped (Ch 8; owner decision, 14 December 2026);
  - **10% reserve** for live-app bug and safety fixes.
- Owner jobs (`ready-for-human`) and tracking issues carry no points and are
  reported apart.
- **Work in progress:** no fixed number of stories (owner, 27 December 2026); at most 2 open
  pull requests per issue, and at most **12 open pull requests into `dev`** in all
  (owner agreed to a limit, 29 December 2026), drafts included, Dependabot's and forks apart. At the
  limit, finish, review or land one before opening another; `pr-open.mjs`
  refuses, and `--over-limit "<reason>"` is for an incident, a security fix (give
  a neutral reason: it is public), a repair of `dev` or staging, or work the owner
  asked for now. The figures come from GitHub's list of pull requests into `dev`. Split changes
  above 500 hand-written lines (additions plus deletions) or use `--large "<reason>"` when the work
  has to stay together. In the week of 22 December the
  calmest quarter had 11 or fewer open (median 17, peak above 50). Heavy jobs
  (tests, builds, installs, Docker, e2e) follow the machine-wide `heavy` wrapper limit in
  [agents/tool-usage.md](agents/tool-usage.md) (one at a time on the shared
  machine); this page does not set its own number. Stop starting,
  start finishing.

## Events (Ch 19-22, Grenada time)

| When | Event | Timebox | Output |
| --- | --- | --- | --- |
| Monday, by 09:00 | Sprint planning (Ch 19) | 1 hour | The ScrumMaster loads the sprint: picks Ready stories to the low end of velocity within the 70/20/10 split, drafts the goal and posts it on the sprint tracking issue. **The owner approves the goal by 09:00.** |
| Every morning | Daily scrum (Ch 20) | One push message | Done, next, impediments, "Needs you" |
| All week | Execution (Ch 20) | — | Swarm on the goal; board Ready → In progress → Review → Done |
| Wednesday | Refinement (Ch 6) | 10% of capacity | About 10 issues Ready for the next sprint |
| Sunday | Sprint review (Ch 21) | 30 minutes | **Audience: the owner only.** A phone review pack shows each done story on the frozen Sunday staging snapshot (`review-YYYY-MM-DD`, see Release); the owner accepts or rejects each; the backlog is re-ordered |
| Sunday, after the review | Retrospective (Ch 22) | 30 minutes | Set the stage, gather data (velocity, CI failures, incidents), insights, **at most 2 actions filed as stories in the next sprint**, close |

Daily scrum metrics: `node scripts/metrics/flow-report.mjs` (last 7 days; `--since YYYY-MM-DD --until YYYY-MM-DD`, `--json`) prints merge times, dev-to-production wait, issue age, estimated flow efficiency and skipped release days; the lead reports it with the tokens per merged PR (`docs/agents/run-records.md`).

At the half-year review the whole operating model is inspected and adapted (Ch 23).

## Flow inside the sprint

| State | Where it shows |
| --- | --- |
| Ready | Issue in the sprint milestone with `ready-for-agent` |
| In progress | `agent-claimed` on the issue, or a task pull request |
| Review | Pull request open, CI running or review in progress |
| Done | Meets the Definition of Done below |
| Blocked on owner | `ready-for-human`, or a pull request left unmerged with the blocker named |

Sprint work first: builders and factory routines take the current sprint's
issues before anything else (outside it only for an `incident`, or when the
owner names the issue). A new request goes to the backlog unless production is
broken, data is at risk, or the owner says so.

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
- Daily intake sweep (Scrum Master): every new issue gets a type, one area,
  story points or `needs-shaping`, and a sprint or a horizon within 24 hours.

## Definition of Done

An item is done when it is **merged into `dev`, CI is green and it is on
staging** (owner decision, 14 December 2026; staging promotes every
three hours, day and night), and:

1. the acceptance check is met; a test failed before the change and passes
   after it (a docs-only or configuration change says what was checked);
2. **CI is green** on the pull request's head;
3. a fresh-context review and a `security-reviewer` pass have no open blocking
   finding (record formats in [agents/workflow.md](agents/workflow.md));
4. the generated client and `openapi.json` are in sync, and the docs and the
   nested `AGENTS.md` the change makes wrong are fixed in the same pull
   request;
5. no new allowed rule-breaks (ADR-0077 baseline);
6. the issue is closed with `Evidence: <run url | sha | endpoint |
   screenshot>`, checked in that session.

"On staging" comes from the automatic `dev → staging` cut and the staging
journeys (`staging-smoke.yml`). Acceptance happens at the Sunday review (Ch 21).
Production takes what passed the staging journeys.

**Feature switch rule (owner decision, 15 December 2026).** A user-visible
feature ships to production **behind a feature switch** (a flag in the
`feature_flags` module, ADR-0020; the story names the flag key) and is
**switched on only after the owner accepts it at the Sunday review**. "Merged
and on staging" stays the Definition of Done; acceptance is what turns the
switch on, and a rejected story leaves it off. Backend fixes and safety work
(bug fixes, security, monitoring, backups, data integrity, factory tooling) ship
normally with no switch. A story that is user-visible but cannot sensibly be
switched (for example a pure copy or layout fix to an existing page) says so in
its acceptance checks and is reviewed by the owner on staging before it is
approved for production in the morning summary. A story the owner rejects at
the Sunday review becomes a `bug` issue in the Product Backlog (Ch 6, Ch 21).

## Live Stripe (14 December 2026)

The owner states that live Stripe is on in production. This is recorded in the
14 December amendment to
[ADR-0065](adr/0065-barrels-app-subscriptions.md); the repository cannot show
the production flag or key, so a separate issue holds the owner check command.

## Release

Unchanged by the framework. The owner's approval is needed from production
onward.

Owner decisions, 15 December 2026 (Ch 18 release planning: the date is fixed,
the scope flexes; Ch 21 review) and 21 December 2026 (a second daily window, so a
missed or late morning does not cost a whole day).

| Time (Grenada) | Step | Who |
| --- | --- | --- |
| Weekdays, hourly at :17 from 08:17 to 17:17 | `dev → staging` cut, automatic; a dropped slot is covered by the next hour. Skipped when `dev` equals `staging` or a staging deploy is running. (This replaces the earlier twice-a-day cuts at 09:00 and 17:00.) | `promote-staging.yml` |
| After each cut | Staging smoke and journeys on that exact commit | `staging-smoke.yml` |
| Every morning, about 07:30, and every afternoon, about 13:30 | **Release candidate summary** (morning and afternoon window, weekdays and weekends alike) posted on the sprint tracking issue: version, number of changes, staging journeys passed, and whether `release-readiness.mjs` passes. The afternoon run is skipped (and says why in its run log) when nothing new reached staging since the morning summary (unless that summary was NOT READY and readiness passes now), or when a release for the current staging sha is done. An open staging → main PR follows `staging`, so the owner merges it with `gh pr merge <n> --merge --match-head-commit <approved sha>`, quoted in the PR body by the agent | `release-candidate-summary.yml` |
| After a summary | **The owner's one approval per window:** reply yes or no. Counts only from `Marcus100`, as a reply to the `github-actions[bot]` summary that names its version and staging sha, and only for that summary: a morning yes never authorises the afternoon sha, nor the reverse; any other reply is ignored. One yes authorises agents only to open the `staging → main` PR for that exact sha and prepare the draft release and notes for that version; the owner merges the PR, publishes the release and approves the `production` environment. | The owner |
| Sunday morning, morning run only | **Review snapshot:** the staging sha is recorded as `review-YYYY-MM-DD`, frozen for the review | `release-candidate-summary.yml` |

Rules:

1. **One approval per window, two windows a day (about 07:30 and 13:30 Grenada);
   skipped means dropped.** If the owner does not reply, or
   says no, nothing ships from that window and the next summary replaces it. There is no
   queue and no standing approval. The 21:00 nightly go or no-go is retired.
   Production still takes the readiness gate (rule 4) on the exact commit.
2. While `PROMOTE_STAGING_ENABLED` is `true`
   (`gh variable get PROMOTE_STAGING_ENABLED`),
   agents never open, merge or arm auto-merge on the staging pull request.
   Merges into `dev` carry on at any time, with one exception (decided
   22 December 2026): **when Staging Smoke has been red for more than two
   hours, only three things enter the merge queue: the fix for the smoke
   failure, a repair of a red `dev`, and a hotfix the owner has called**;
   everything else waits until it is green. Each of the three still needs every review and
   check, and an agent never changes the smoke gate setting. The lead session watches
   Staging
   Smoke and holds the queue; a merge already in the queue may finish.

   The owner allowed the lead to start the promotion out of schedule on
   21 December 2026 ("you can update staging whenever"): to staging only, when
   `dev` is green and the last Staging Smoke passed, telling the owner
   afterwards (`gh workflow run promote-staging.yml --ref main`), while `main`,
   releases and production still need the owner's yes each time. The journeys
   run from the deployed commit, so a test fix helps only after the next
   staging update. Every check of the workflow still applies, its smoke gate
   included: while the last completed Staging Smoke is not green it refuses the
   cut, so a fix that has to ship through a promotion needs the owner to set
   `PROMOTE_STAGING_SMOKE_GATE` to `off` for that cut and remove it afterwards.
   The owner then starts the cut, or asks the lead to, as soon as the fix is in
   `dev` and `dev` is green, without waiting for the next hourly slot.

   The owner can pause the automatic cut with the `PROMOTE_STAGING_HOLD`
   repository variable. Details:
   [operations/staging-promotion-automation.md](operations/staging-promotion-automation.md).
3. Production takes what is on staging, never anything newer.
4. **Skip, never force.** No release when staging has nothing new, or the
   smoke or journeys run is red or aborted. There is no override (owner
   decision, 9 December 2026): fix and re-run on the same commit. A failed journey
   of a parked product warns and does not turn the run red
   ([testing.md](testing.md)).
5. A contract migration that deletes or renames data goes out only on a day
   the owner explicitly approves, after the backup gate passes.
6. A hotfix can go out at any time through the same staging step.
7. **Versions:** the Draft Release workflow picks the next patch number
   (`v1.18.0` becomes `v1.18.1`). A minor or major release is chosen by the
   owner, who passes the tag by hand (`gh workflow run draft-release.yml
   -f tag=v1.19.0`). The steps are in
   [operations/release-runbook.md](operations/release-runbook.md).

There is no release freeze (owner, 27 December 2026): small, tested releases go
on during trials and launches, each with the owner's yes.

The owner can also call an extra release at any time; it follows the same
gates (runbook).

### Sunday review snapshot (Ch 21)

On Sunday morning the Scrum Master (the workflow, in its 07:30 morning run only) records the
staging commit sha and freezes it as the review tree under the name
`review-YYYY-MM-DD` (the Sunday's date). It is a **reference recorded in the
review pack and on the sprint tracking issue, not a pushed git tag** (agents
never push tags). The review pack shows each done story as it behaves on that
sha, so the tree does not move under the owner while staging keeps taking
cuts. Anything merged after the snapshot is reviewed at the next Sunday review.
Findings are checked against the snapshot sha. Steps:
[operations/release-runbook.md](operations/release-runbook.md) → Daily release
approval and the Sunday snapshot.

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
tracking issue at its close on 14 December. From Sprint 3 velocity is measured
in story points as a range and is never used as a cap.
