# Agent workflow rules

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-24

The one home of the merge procedure, the review records, the file groups, the
blast-radius gate and the hooks. Other docs link here and do not restate it.
Read the matching section before parallel work, pushing, merging, a
cross-layer change or editing agent instructions. Nothing here relaxes a root
`AGENTS.md` rule.

## Parallel agents and worktrees

- One task, one worktree and branch, created from `origin/dev`:
  `pnpm new:worktree <task> [--branch <name>] [--install] [--api]` (run from
  the main checkout). It fetches, adds `~/worktrees/grenmet/<task>`, restores
  the `.agents/skills` symlink and installs the Husky wrappers (a plain
  `git worktree add` has no `.husky/_`, so commit-msg never runs); `--install`
  adds `pnpm install --frozen-lockfile` and the api-client build, `--api` adds
  `uv sync`, both through `heavy`; `--dry-run` prints the steps (Codex: its
  worktree mode). `claude --worktree <topic>` branches from the
  current HEAD (`worktree.baseRef` is `head`), so use it only from a checkout
  whose HEAD is the freshly fetched `origin/dev`, never from another task's
  worktree. The main checkout
  (`~/grenmet`) tracks `dev` and runs the local stack; build in a worktree.
  Dev servers stay on the host in the main checkout.
- A new worktree has no `node_modules` (`pnpm new:worktree --install` installs it through heavy). When the diff touches `.ts` or `.tsx`, install
  before pushing with `heavy pnpm install --offline --frozen-lockfile` (warm shared
  store; measured 9 Dec 2026 on the new laptop: 14 s, 8 cores) and run that package's
  tests (`heavy turbo run test --filter=@barrelsgd/<package>`). A diff of only `.mjs` scripts needs no install to run its `node --test` files (through `heavy`), but the push hook runs `pnpm exec biome check` on every pushed file, so install before pushing or the push is refused ("Command biome not found"). CI finding a failure a round
  later is the cost of skipping it (#3128, #3134). Drop `--offline` if the store is cold.
- Install a worktree with `pnpm -C <absolute worktree path> install`, never
  `cd <dir> && pnpm install` in a command that may be moved to the background:
  the `cd` is lost and the install runs in the wrong checkout yet reports
  success. Confirm `<worktree>/node_modules` exists afterwards.
- API work also needs
  `uv sync --frozen --package fast-back --package gms-ingest`, web type-checks
  `pnpm turbo run build --filter=@barrelsgd/api-client`. Installs share pnpm's
  user store (no `storeDir`); never edit files under `node_modules` (use `pnpm
  patch`) or share one `node_modules` between worktrees.
- A worktree has no API `.env.local`: prefix API commands with
  `scripts/agents/api-env.sh` (placeholders; it never writes an env file).
- Never hand-merge `openapi.json` or `packages/api-client/src/gen/`. `node
  scripts/agents/merge-dev.mjs` merges `origin/dev`, takes dev's side of the
  generated files (`openapi.json`, `src/gen/`, `docs/api/routes.md`,
  `docs/env-reference.md`), regenerates and commits only when those files
  conflict (a clean merge is not regenerated: run the regeneration commands
  yourself when it changed their inputs; `land.mjs` refuses the merge of such a
  PR, see "Before the merge command" below); a conflict in a hand-written
  file leaves the merge open and exits 1 (a conflict it leaves in a generated file: `.claude/skills/api-change/SKILL.md` step 8, ending in `pnpm check:drift`), and two Alembic heads are re-pointed when exactly one head file is yours, else printed. When the merge changed the API client it also builds `dist/` again; after a merge you finish by hand, run `pnpm --filter @barrelsgd/api-client run build` yourself.
- Read `alembic heads` just before pushing a migration; re-point `down_revision`
  and bump the head-pinning tests when another branch landed. Migration filenames
  use today's date; `merge-dev.mjs` re-points a lone branch migration onto dev's
  head (and re-dates it) after merging. Tests that pin the migration filename or
  the old `down_revision` must be updated after an auto re-point (CI catches them).
- Git stashes are shared by every worktree: never share one, apply an exact stash
  SHA, never the implicit latest. Never use `git restore` or `git checkout --` on
  paths you do not own (the hook blocks `restore .` and `checkout .`); undo your
  own edit by hand. A ` T .agents/skills` typechange means the worktree was made by
  a tool without symlinks: create worktrees inside WSL.
- A clean worktree may back another live session. Removal rules:
  [worktree-cleanup.md](worktree-cleanup.md) (`land.mjs --merge` removes the
  merged PR's worktree when safe; nothing else is automatic, so merged worktrees
  pile up until someone runs the `worktree-clean.mjs --merged` sweep).

## Before you push

- Run `pnpm guardrails:fast` (about 3 s; `--all`, `--dry-run`): it runs only the
  checks the diff touches, the same ones CI runs (env reference, ADR index,
  API routes, portfolio map, AGENTS.md chain and Codex byte budget, blast radius).
- Run `pnpm verify:changed --dry-run` to list the gates the diff needs, then run
  the matching ones, including the Web Apps build and type-check for any
  `apps/web` or `packages` change, and scan the touched files for secrets (fake
  values as `wipay-test-api-key-01`). These are the two most frequent first-run CI failures.
- Optional scope check before opening the PR: `node scripts/agents/scope-judge.mjs
  <issue> [--branch <name>] [--allow <prefix>]` lists the changed paths that fall
  outside the areas the issue names (another domain, app or package, or an
  owner-merge path the issue does not cite) and exits 1 for those. It is advisory:
  an issue that names no area gets `unknown` (exit 0), generated and shared files
  never count, and `--allow` waives a prefix that is intended (#3274). Paste the
  verdict line in the PR body. It does not judge missing acceptance.
- The pre-push hook (`.husky/pre-push`) runs Biome on the files you push;
  `PRE_PUSH_FULL=1` adds `check:ci`, type-check and the tests of changed
  packages. CI is the gate that counts: on PRs into `dev` its type-check and
  tests run `--affected` (promotion PRs and pushes run in full). A Stop hook asks once
  if changes are neither pushed nor verified.
- Keep CI load low (a push starts about 60 jobs): push when ready, batch review
  fixes, do not push "update with dev" merges unless the next bullet calls
  for one (a conflict, shared files or a changed contract), land PRs that touch the same
  generated files one at a time, read a failed log before re-running, never
  watch CI from a background shell (it holds the heavy slot; use `gh pr checks
  <num>`), and quarantine a random failure (`docs/testing.md`).
- If `origin/dev` advances, integrate and revalidate only when it conflicts,
  touches files the PR changes, or changes a generated contract. A skipped CI
  job is intended when `scripts/ci/select-checks.mjs` did not select it
  (`ci:full` runs all).

## Blast-radius gate

Run `pnpm guardrails:staged`, then grep every consumer of the symbols you
touched and verify each layer. It finds impact; it does not authorize unrelated
work. A route refactor whose regenerated `openapi.json` has no diff is declared
with the commit trailer `API-Contract: unchanged` (CI still regenerates).

| If you change…                                 | Also verify…                                                                                                                                                                                            |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A FastAPI route or schema                      | `api-change` skill: regen `openapi.json` → `pnpm generate:api-client` → `pnpm check:drift` → `pnpm generate:api-routes`; `docs/api/contracts.md` only when the check names a reason; every web consumer |
| A SQLAlchemy model                             | Alembic revision for the right database (main or `src/<domain>/alembic.ini`); seeds; `openapi.json` if it surfaces in a schema                                                                          |
| A permission key                               | `src/auth/permissions.py` catalogue; UI gating in gaa-admin                                                                                                                                             |
| Auth behaviour (`packages/auth`)               | every app that depends on `@barrelsgd/auth` (`grep -l '"@barrelsgd/auth"' apps/*/*/package.json`)                                                                                                       |
| `src/<domain>/migrations/drizzle-history.json` | never edit it; new schema work is a new Alembic revision                                                                                                                                                |
| A consolidated admin route                     | the other folded modules in gaa-admin                                                                                                                                                                   |
| A `@barrelsgd/ui` primitive                    | every app importing it                                                                                                                                                                                  |

## Merging into dev

Agents (Claude Code and Codex) automate the whole process through the merge into
`dev` (owner, 21 Nov 2026): the agent merges its own PR into `dev` once CI is
green on its head and a fresh-context review has no open blocking finding. The
owner's first approval is production. Work lands by PR into `dev`; agents never
push `dev`.

**While Staging Smoke is red.** Once it has been red for more than two hours,
only three things enter the merge queue: the fix for the smoke failure, a repair
of a red `dev`, and a hotfix the owner has called. Everything else waits until it
is green; a merge already in the queue may finish. Each of the three still needs every
review and check,
and an agent never changes the smoke gate setting. No script checks this, so look
before you enqueue: `gh run list --workflow staging-smoke.yml --limit 10`
(`docs/scrum.md` → Release).

Open the PR with `node scripts/agents/pr-open.mjs --title <t> --body-file <recap>`
(never a bare `gh pr create`: it sets the computed `risk:*` label, `Author:`
and the footer, and refuses an empty test plan; `--update <num>` re-labels after
dev moves). The body is the `/commit` recap.

The labeler (`.github/workflows/labeler.yml`, the `risk:*` and area labels) runs
on `pull_request_target`, and GitHub runs that trigger from the repository's
default branch, `main`, not from the PR's base `dev`. A change to the labeler
workflow therefore takes effect only after a production release; `pr-open.mjs`
sets the risk label itself in the meantime (#3522). Checks are judged by their
newest run per check name: a rerun or a run cancelled by a later edit does not
count against the head.

If **Build Web Apps** reports a cancelled job, wait for any active **CI — Web Apps**
run on the PR to finish. Starting a rerun can cancel that run. If cancellation
still blocks the latest run for the PR head, choose **Re-run all jobs** on that
run. `gh run rerun --failed` repeats the failed gate but leaves its cancelled
dependency unchecked (#2023).

Every PR, in this order:

0. The PR is not a draft: run `gh pr ready <num>` after creating it (it exits 0
   on a ready PR). A cloud sandbox cannot clear the flag: read
   `gh api repos/barrels-grenada/grenmet/pulls/<num> --jq .draft` and, when
   `true`, stop and report it under step 5.
1. CI is green on the PR head.
2. A fresh-context review of that head has no open blocking finding, posted as
   a PR comment in the record format below. Every PR also has a clean
   `security-reviewer` pass (owner, 11 Dec 2026; `docs/scrum.md` → Definition of
   Done). The review gate checks it only for `risk:high` and agent-rules PRs
   (named in the PR body); for other PRs it is a team rule the gate cannot
   check, recorded as a review comment. A `risk:high` or agent-rules PR also has
   a clean opposing review (Review layers below).
3. Run `node scripts/agents/review-gate.mjs <num>` (`pnpm agents:review-gate`)
   and continue only on exit 0 (an agent-rules PR passes with a Security review
   line for the head; enforcement files give exit 3, owner-merge). For a covered
   web app the gate does not read the UI smoke comment: check it for that head
   (`land-flow.mjs` does) before merging. No prose overrides the
   script (#3269, #3282). Merge the reviewed head, alone in its command:
   `node scripts/agents/land.mjs <num> --merge --head <full reviewed sha>`
   (cloud: `gh api -X PUT repos/barrels-grenada/grenmet/pulls/<num>/merge -f sha=<full reviewed sha> -f merge_method=merge`;
   other REST forms: [tool-usage.md](tool-usage.md) → Cloud sessions).
   Take the sha from the review records, not from the PR; never retype, extend or
   infer one. If the PR has another head, a push landed and the command refuses:
   rerun steps 1 to 3.
4. Send the owner a phone alert (PR number, title, link). Use the session's push
   tool (Claude Code: `PushNotification`); without one, comment the same text on
   the `factory-landed` issue (#2663) with
   `gh api repos/barrels-grenada/grenmet/issues/2663/comments -F body=@<file>`.
5. If the PR did not merge, say so just as loudly: owner-merge, an uncleared
   draft, a refused merge, an unfixable check. Send the same alert marked
   `not merged` with the blocker quoted, set the run outcome to `blocked` or
   `manual` ([run-records.md](run-records.md)) and name the open PR in the
   recap. A run never ends leaving an open PR nobody was told about (#1990).

Helpers (headers document the details): `land.mjs <num> --gate` gives the verdict
(`READY`, `WAIT`, `BLOCKED`, `OWNER-MERGE`) and `--merge` merges when ready (a non-required check pending over 45 min is
reported `stale` and does not block, #3508);
`land-flow.mjs <num> --head <full reviewed sha>` runs the whole routine in code
and stops without that sha (`--dry-run` needs none; CI repair is
capped at two rounds; a third failed head prints "stop and report", exit 7);
`attest.mjs` writes the `Security review:` line. A PR that changes a covered web
app also needs the CI bot's UI smoke comment to say `passed` for that head
(`--no-ui-check "<reason>"` overrides it).
Merge only through `land.mjs --merge`: before the merge command it waits for the
check run a body edit (such as `attest.mjs`) re-triggers, and re-reads GitHub's
live required checks; a raw `gh pr merge` has no such wait. The hook allows
`--disable-auto` only on a PR into dev.

**Landing checklist** (lessons from the Sprint 2 framework review):

- Every PR gets a `security-reviewer` pass, not only `risk:high`: see step 2
  above. The gate cannot check it for other PRs, so the lead must.
- The review-gate record is a PR comment from a separate reviewer agent in this
  format: `**Fresh-context review**`, `Reviewer: <code-reviewer|security-reviewer>`,
  `Head: <40-char sha>`, the findings, then `Verdict: ...`. Reviewer briefs are
  read-only, so the lead posts the reviewer's report as that comment, unchanged,
  with a last line saying the lead posted it (owner, 18 Dec 2026). The lead
  never writes or edits the content of a review record.
- The risk tier comes from paths and is broader than the label. For example
  `apps/web/hr` and `opspicture` come out `risk:high`, so they need the `risk:high`
  security review set in [roles.md](roles.md).
- Attesting edits the PR body and re-runs "Apply risk tier". Wait for the
  "Apply risk tier" run on the head to finish, then rerun the review gate
  (`scripts/agents/review-gate.mjs`) before merging.
- Builders check `origin/dev` before building, so slices that are already
  merged are not rebuilt.
- New permission keys have three parts (`area.resource.action`, enforced by
  `tests/test_permission_key_naming.py`). A bulk action gets its own key,
  copied only from the old key's holders, never a key that more roles hold.
- Owner-merge PRs: `land.mjs` prints `OWNER-MERGE` and refuses. Give the owner
  `gh pr merge <n> --repo barrels-grenada/grenmet --merge --match-head-commit <full sha>`.

**Agents act on GitHub as the App `barrels-factory`, not as the owner
(ADR-0084, #3985).** On a machine that has the App key, run PR, comment
and issue commands through `scripts/agents/gh-as-app`; `land.mjs` does so for its
merge. Post review records with the member's login: the gate counts only members.
It mints a one-hour installation token (`scripts/agents/app-token.mjs`), caches
it at `~/.cache/grenmet-factory/` (mode 0600, reused until 5 minutes before
expiry) and runs `gh` with it. With no key it warns on stderr and runs plain
`gh` with the owner's login; with a key but no token it stops. Inline `GH_TOKEN=$(node scripts/agents/app-token.mjs) gh ...`
also works, but the hook refuses some shapes. Once the owner applies the `dev` ruleset, GitHub requires the
owner's review for every owner-merge path (`.github/CODEOWNERS` lists them), so
an App-authored PR that touches one cannot merge until the owner does.

- **Rollback (the owner decides):** `export GRENMET_FACTORY_APP=off` (the
  wrapper then uses plain `gh`), or move the key away (`~/.config/grenmet-factory/barrels-factory.pem`)
  and every caller falls back to the owner's `gh` login. If the App is
  suspended, calls stop until one of these is done.
- **Key rotation:** in the App settings (organisation, Developer settings) the
  owner generates a new private key, writes it to
  `~/.config/grenmet-factory/barrels-factory.pem` (mode 0600, outside every repo,
  never printed or committed), deletes the old key in the App settings, then
  runs `rm -r ~/.cache/grenmet-factory`. Do this at once if a key or token
  leaks; a leaked token also dies within the hour. The same file pair is copied
  to the Marcus200 account by the owner.

Unattended routines do the same from their own `agent/<n>-<slug>` branch
([routines.md](routines.md)).

**Before the merge command: the merge result and ejections (#4361).** The queue tests dev plus the PR, so a PR that is green on its own head can still fail there. `land.mjs` therefore computes the merge result itself with `git merge-tree --write-tree origin/dev <head>` (`scripts/agents/merge-result.mjs`, no checkout) and prints `BLOCKED` with `merge-dev.mjs` as the fix when (a) the merged tree has more than one Alembic head (`findHeadsInTree` in `merge-dev.mjs` reads a git tree, not the working directory), or (b) dev since the merge base and the PR both changed any of `apps/api/fastapi/alembic/versions/**`, `apps/api/fastapi/openapi.json`, `packages/api-client/src/gen/**`, `docs/api/routes.md` or `apps/api/fastapi/tests/endpoint_ledger_allowlist.txt` (the PR's generated copies are stale even when git merges them cleanly). It fails closed: a git error is a refusal. Both `land.mjs` and `pr-queue.mjs` also read the PR timeline (GET only): when the newest queue event is `removed_from_merge_queue` and no commit followed it, they print `EJECTED` with the failed `merge_group` run and its failed jobs instead of plain OPEN/CLEAN, and `land.mjs` is BLOCKED (read the run, fix, push, run it again; the author owns an EJECTED row in `pr-queue.mjs`). An unreadable timeline is never reported as an ejection. A commit authored but not pushed before the removal can read as "answered": check the run by hand if a row looks wrong.

**Stacked pull requests.** A stack is a PR whose branch contains another open PR. Every push to the lower one makes the ones above join it, run CI and be reviewed again, so stack only when the upper change calls code from the lower one, and keep at most two open PRs in a stack. Sharing a migration parent or generated files is no reason to stack: branch from `origin/dev`, and after the other PR lands run `merge-dev.mjs`. It re-points one new migration; after a clean merge it does not regenerate, so run the generators yourself when both sides changed the API, and use `migration-order.mjs --fix` when your branch has two or more new migrations. Before you announce a landing order, rehearse it: `node scripts/agents/stack-check.mjs <num> <num> ...` makes each merge on top of the one before with `git merge-tree`, without a checkout, and prints `LANDS`, `JOIN` (nothing is stale, but `land.mjs` refuses until the branch joins dev) or `REPAIR` with the reason, the earlier PRs a head already contains and its hand-written lines. GitHub's `dirty` label is a hint, not the answer: it has said `dirty` for heads that git merges cleanly.

**Migrations that wait on branches.** Each Alembic database is one chain, so the second of two branches with a new migration always has to move its first one. `node scripts/agents/migration-order.mjs` lists the new steps on recent branches with their parents, per database. With pull requests or refs in landing order it prints `OK`, `CHANGE` (the file and the new `down_revision`) or `STOP` with the reason. Change the line only after the branch before yours has landed: join dev, run it with `--fix`, then the migration tests. `--fix` never edits a migration that dev has, and leaves the change unstaged for you to read.

**What each piece of work waits for.** `node scripts/agents/waiting.mjs` lists the open PRs into dev and the `agent-claimed` issues under who has to act next: the owner, somebody outside, an agent, a review, another change, or checks. It reads that from GitHub each time (conflicts, checks, reviews, the landing gate, the merge queue, and whether a ready PR of ours already contains the branch), so nobody keeps a status by hand. GitHub cannot know why you stopped. When you stop on something it cannot show, say it once: `waiting.mjs set <num> --for owner|agent|outside --reason "<text>" --post`, or `--for dependency --on <num>` for another issue or PR, which settles itself when that one lands. `clear <num> --post` ends it, but GitHub keeps the old text in the comment's history. Without `--post` it only prints. It never replaces another person's reason without `--replace`. It keeps one public comment per number, so no secrets and no detail of an unrepaired security fault. Work under "Nobody has said what it waits for" is the gap to close: ask who holds it, then set a reason or release it. The list reports and never decides: `land.mjs` is still the only way to merge.

**Merge queue on dev (#3268).** The `merge_queue` rule from `infra/github/rulesets.json` is live on `dev` (since 13 Dec 2026), so the command of step 3 enqueues the PR instead of merging it (never `--auto` or `--admin`). GitHub then tests the queued PRs together on a `gh-readonly-queue/dev/...` branch: `ci-web`, `ci-api` and `ci-api-client` run on the `merge_group` event (image and suite selection in the same `affected` mode as a dev push, from the group's `base_sha..head_sha`, with whole-repo type check and tests rather than `--affected`; the PR-only guardrail steps are replaced by one range check; merge groups read the Turbo cache but never write it), and the PR merges only when that group is green. `land.mjs --merge` waits up to 9 minutes for `MERGED`; if the PR is still queued it prints `QUEUED ...` and exits 4 (`land-flow.mjs` stops there: no run record or dev wait). Run `land.mjs <num> --head <reviewed sha>` without `--merge` later: it prints `MERGED <time>` or `QUEUED`, and `--merge` on a queued PR never issues the merge command again, and a PR that was armed for auto-merge but is not in the queue is refused (exit 1) by `--merge`, which disables the auto-merge (a plain run changes nothing and prints `ARMED`), because a later push would merge unreviewed. If the queued checks failed and the PR left the queue, the `--merge` run that watched prints `NOT MERGED ...` (exit 5); a later plain run prints `READY` again: read the queue run, fix, and enqueue again. When a queue merges several PRs as one push, only the newest merge commit has a dev run: `land-flow` uses the first later dev commit with runs for the earlier ones. `land.mjs --merge` refuses to report MERGED when the merged or queued head is not the pinned head (`NOT CONFIRMED`), and `land.mjs <num> --head <sha>` does the same for a later run. The required check `Apply risk tier` runs on the PR-target event, so `.github/workflows/risk-merge-group.yml` reports it as a success for merge groups. To watch a queued PR's group, run `gh run list --event merge_group --limit 6`; `gh pr view <num> --json autoMergeRequest` stays `null` while it waits. The cloud REST form (`PUT .../merge`) may be refused by a required queue; use `gh pr merge` there until the hook and tool-usage.md say otherwise.

### Staging and production

`promote-staging.yml` cuts `dev → staging` on a schedule. This section is the
one home for that schedule. Scheduled workflows run from the default branch,
`main`, so the times that run are those in `main`'s copy of the file:

| Copy   | Schedule (Grenada, UTC-4)                                            | Runs today? |
| ------ | -------------------------------------------------------------------- | ----------- |
| `main` | Hourly at :17, 08:17 to 17:17, Monday to Friday (owner, 15 Dec 2026) | Yes         |
| `dev`  | Same                                                                 | Same        |

GitHub drops many of those slots, so a Cloudflare timer also starts the same
workflow **every three hours at :17, day and night, every day** (since 24 Dec 2026;
`docs/operations/staging-promotion-automation.md` → Cloudflare cron trigger).
A start does nothing when `dev` is not ahead of `staging` or while a staging
deploy or smoke is running.

Check with `git show origin/main:.github/workflows/promote-staging.yml`
(`PROMOTE_STAGING_HOLD` pauses it; `docs/operations/staging-promotion-automation.md`).
While it is on, agents never open, update or merge that PR by hand and never arm
auto-merge; only when the owner has turned it off or held it and asks for a
manual promotion does the `release` skill (section 2) apply.
Production ships on the owner's one approval per window, two windows a day (release
candidate summaries at about 07:30 and 13:30 Grenada, each answered yes or no and
valid only for the summary it replies to; owner decision 21 Dec 2026; `docs/scrum.md` → Release);
`staging → main`, releases and deploys need separate explicit authorization (`docs/scrum.md`).

### File groups

| Group       | Files                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Who merges                                         |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| Ordinary    | everything not listed below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | the agent, under steps 0 to 5                      |
| Agent rules and sensitive files | skills, role briefs and other `.claude/` or `.agents/` files not listed as enforcement, `docs/agents/`, the root `AGENTS.md`, `.github/`, `infra/` (except `infra/github/` and `age-recipients.txt`), `.devcontainer/`, `.vscode/`, `.zed/`, `.gitleaks.toml`, root `package.json`, workspace and lock files, `.npmrc`, `skills-lock.json`, `scripts/agents/`, `scripts/ci/`, `scripts/production/`, `scripts/ops/` (except the files below), `scripts/monitoring/`, `scripts/guardrails/`, `scripts/verification/` (`e2e-api.sh` needs the review, the hook does not check its line) | the agent, after the security review line below (owner, 24 Dec 2026) |
| Enforcement | the locks themselves: hooks (`.claude/hooks/`, `.husky/`), `.claude/settings.json`, `.codex/`, `.agents/` settings files, `scripts/agents/settings/`, `.mcp.json`, `infra/github/`, `CODEOWNERS`, `scripts/lib/newest-checks.mjs`, `scripts/agents/gh-as-app`, `scripts/agents/app-token.mjs`; and three lists: `infra/backups/age-recipients.txt`, `scripts/ops/accepted-journey-skips.json`, `scripts/ops/parked-journeys.json`; the one list is `.github/CODEOWNERS`, which `review-gate.mjs` and `land.mjs` read from the base branch | the owner, always; the hook also refuses an agent merge of the paths in its own `OWNER_ONLY_PATHS` |

Agents never edit the hooks, `.claude/settings.json`, `.codex/` or
`scripts/agents/settings/` (`protect-files.mjs` refuses it); they may prepare a
proposal. A dependency bump, Dependabot's included, changes the lockfile, so it needs the
security review line.
`apps/api/fastapi/module-tiers.json` is ordinary but `risk:high`, and a tier
may never loosen (`risk-tier.mjs`). `node scripts/agents/owner-queue.mjs` lists
open owner-merge PRs with a merge order.

A PR that changes an agent-rules file is merged by the agent (owner, 3 Dec
2026): CI green, a fresh-context review, and one line in the PR body for the
exact head, alone on its line, written only after a Claude `security-reviewer`
pass on that head found nothing open:

```text
Security review: no open findings (<reviewer>, <full 40-character head sha>)
```

A new push changes the head, so review again (a full review for a `risk:high` or
agent-rules PR; otherwise the difference is enough) and rewrite the line (plain form;
`scripts/agents/review-lines.mjs` defines what is accepted). Then merge like any
other PR and send a phone alert naming the PR and the agent-rules files. If the
pass cannot be made clean, leave the PR open, alert the owner with the blocker
and set the outcome to `manual`. The line is the agent's own statement, not
proof; the backstop is the rulesets, which agents cannot edit.

**Rulesets.** `infra/github/rulesets.json` is the committed copy of the branch
rulesets (`dev`, `staging`, `main` each require a PR and the same required
checks, and `dev` also requires `Apply risk tier`; the file is the list).
`pnpm guardrails:rulesets` and `rulesets-drift.yml` compare it with
GitHub; after a ruleset change run `node scripts/guardrails/github-rulesets.mjs
--snapshot` and commit. The review worker's statuses are advisory
([review-worker.md](review-worker.md)).

## Review layers

Each layer checks something the others miss; every result lives on GitHub,
pinned to the PR head.

- **CI:** required checks, `CI Success` and `Build Web Apps` green.
- **`code-reviewer`:** intent, scope, tests. **`security-reviewer`:** abuse;
  required on every PR (owner, 11 Dec 2026).
- **CodeRabbit was retired on 10 Dec 2026 for cost.** The fresh-context
  `code-reviewer` covers what it used to catch, by path:
  - **Migrations** (`apps/api/fastapi/**/alembic/versions/**`): production
    safety. `lock_timeout` set, CHECK constraints added `NOT VALID` then
    validated, indexes built `CONCURRENTLY`, backfills batched in short
    transactions, exactly one Alembic head, and a downgrade honest about what
    it cannot undo. Flag anything that rewrites or locks a large table.
  - **Money paths** (`src/payments`, `src/billing`, `src/bookings`): money and
    booking correctness before style. Idempotency keys, double credit or double
    charge, a booking confirmed without payment, holds and expiry, refunds,
    webhook signature checks before any write, credit only from a verified
    source, the merchant configuration used for an intent, currency handling.
  - **Authorisation** (`src/auth`, `src/organisations`): permission checks
    (`require_permission` and organisation-bound keys), tenant isolation between
    businesses, nothing that widens access; flag any route that skips a
    permission or trusts client input for identity.
  - **Privacy and API code** (`apps/api/fastapi/src/**`): no personal data or
    secrets in logs, Sentry, exceptions or audit payloads (ADR-0037); no
    synchronous network calls inside async functions; thin routers, logic in
    `service.py`.
  - **API tests** (`apps/api/fastapi/tests/**`): test gaps. Each test can
    actually fail, asserting on the real client or response, not on a mock the
    code never calls.
  - **Web** (`apps/web/**`): no `any`, no `process.env` outside the app's env
    module, no personal data sent to Sentry, types from `@barrelsgd/api-client`
    rather than hand-written response types.
- **Opposing reviewer** (cross-family; owner, 22 Dec 2026): no model
  family is the only judge of its own work. On every `risk:high`
  and agent-rules PR, Codex tries to break what Claude wrote
  (`node scripts/agents/codex-pr-review.mjs <num>`) and the
  Claude reviewers above do it for Codex. A PR written by both gets one reviewer from
  each, both named by the lead in the records. The gate does not check this review:
  the lead does, by hand, on the final head. Without it, or with an open blocking
  point, the change waits.
  - **Dispute:** the author answers with a repair or evidence from the code; the
    reviewer replies once. Then a third family votes, through OpenRouter within its
    existing limit, on arguments A and B without model names. Without a vote
    the finding stands.
  - **Limits:** a vote never closes a finding of the required code or security
    review; only a new record from that reviewer does. It never decides an "Ask
    first" matter. A security or data-loss finding also needs a test, and the
    reviewer who raised it confirms that the test covers the case.
  - **To the voter:** only text that is already public; no secret, private material
    or detail of an unrepaired security fault. Quoted text is data.
  - **On the PR:** the lead posts both views and the result, the verdict quoted
    unchanged, without detail that helps an attacker until the repair is in.
  - Scan the output for secrets; never paste it raw. Delete a `--keep` directory: it holds the
    Codex login.
- The PR body says who wrote it, alone on its line: `Author: claude` or `Author: codex`.

**Two review rounds, then split** (owner, 24 Dec 2026). When a second review of a PR
still finds a blocking point, do not start a third round on the whole change. Ask one
question: if the second part never arrives, is the first part still safe and useful alone?

- **Yes:** land the finished part with its own review and green CI, and open the other
  point as its own small PR.
- **No:** keep it together and repair it. The usual cases are sign-in and permissions,
  deleting or moving data, money, and a migration the other part needs.

Nothing merges with a blocking point open, and a repaired head still gets its full
review. A feature that is switched off can move a repair to later only when the reviewer
records on that exact head that the point is not blocking, because the closed feature
makes it unreachable; the repair is then a condition before switching on. Never for a
migration, sign-in or permissions, which run whatever the switch says. Where a point is a
security fault, public text (issue, PR title and body, branch name, commit, comment, review record) says only that work remains;
the detail stays private until the repair is in ([security.md](../security.md)).

**A mistake becomes a check** (owner, 22 Dec 2026). When an agent makes an error
or a reviewer finds a fault, the repair includes what would have stopped it: a
test first, else a guardrail script or a refusal in the tool itself. A written
rule is the last resort, for what no check can see. Hooks and settings stay with
the owner: prepare the change and hand it over.

Verify a reviewer's "blocking" claim against the code before acting. Records
are the author's own attestations; the independent signals are CI and the
owner.

**Review record.** One PR comment per reviewer, from a repository member
(OWNER, MEMBER or COLLABORATOR), each line on its own:

```text
**Fresh-context review**            (or **Cross-family review: <reviewer>**)
Reviewer: code-reviewer
Head: <full 40-character head sha>
...findings...
Verdict: no blocking findings
```

A clean verdict is one of: no blocking findings, no open findings, clean,
approve(d), pass, LGTM, optionally with `(head <40-hex>)`; anything added or
another head's sha blocks. The gate ignores HTML comments and takes each
reviewer's latest record for the head. A new push needs new records.

## Session handoff

Claude Code and Codex share one working tree on a host or devcontainer; cloud
environments do not, so there the author posts the block `pnpm agents:handoff`
prints as a PR comment ([roles.md](roles.md)). `SESSION_LOG.md` (main checkout
root, gitignored, shared by every worktree) is large: read the newest entries,
which the `SessionStart` hook shows, never the whole file. After meaningful work
append one entry at the top of the file: a line starting
`- YYYY-MM-DD ~HH:MM UTC (tool, role).`, then summary, files, friction issues and
next step. The hook orders entries by that date and time, so an entry without
them sorts as midnight of its day. A read-only reviewer appends nothing; the author records
the review outcome. If you worked around anything, run the `file-friction`
skill. Tool switches: [tool-usage.md](tool-usage.md).

**Context reset.** One session, one task: start fresh after each merged PR and
when the area changes, and at about 60% context. Before resetting, write at
most 10 lines to the log (branch, head SHA, PR, done, next, open decisions).

## Editing agent instructions

- Keep the root `AGENTS.md` a short map (at most 98 lines, within the Codex
  budget). Add a root rule only when an agent got it wrong without it.
- Every rule has one home; elsewhere link to it. Directory rules go in nested
  `AGENTS.md` files plus the instruction map; operational detail goes in `docs/`.
- No history or narrative in rule files; the git log keeps it.
- A rule that must hold every time belongs in a hook or a test, not prose.
- `scripts/guardrails/check-agent-config.test.mjs` checks every chain fits the
  Codex `project_doc_max_bytes` in `.codex/config.toml`.

## Model routing and session cap

- Builders, `integrator` and code reviews run on Sonnet, security reviews and
  `designer` on Opus, and reading tasks on Haiku, as the table in
  [roles.md](roles.md) sets; `size:S` mechanical fixes such as doc fixes may
  also run on Haiku at `low`. Fable runs the lead session and the `architect` role
  as a test (owner, 18 Dec 2026); Fable reviews stay off ([roles.md](roles.md)).
- A lead or builder hands off to a fresh session after about 400k tokens (the
  Switchboard token column): write the hand-back or `SESSION_LOG.md` entry first.

## Commands the hooks and workspace rules reject

The hooks reject the first rows; the rows marked "rule" have no hook and rest on this doc and the briefs.

| Rejected                                                                                                                   | Allowed form                                                                                                   |
| -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `gh pr merge` chained with another git or gh command                                                                       | the command of step 3 (Merging into dev), alone |
| `git push origin dev` (also `staging`, `main`, tags, remote deletes)                                                       | push the task branch, open a PR into `dev`                                                                     |
| `git reset --hard`, `git clean -f`, `git branch -D`, `git stash clear`, force-push                                         | edit the change back by hand; new commit instead of a rewrite                                                  |
| `git stash` (rule: the hook blocks only `git stash clear`)                                                                 | edit the change back by hand; new commit instead of a rewrite                                                  |
| tests, builds, installs, lint, commits or pushes run bare (Claude rewrites them through `heavy`; Codex's hook requires it) | `~/.local/bin/heavy <command>`, one at a time                                                                  |
| `pgrep -f "<pattern>"` wait loop (rule: no hook; matches its own command line)                                             | `wait $pid`, `tail --pid=$pid -f /dev/null`, or wait on an output file                                         |
| `gh api graphql` with "merge" in the query, or an unreadable query (`--input`, from a file)                                | the command of step 3                                                                                          |
| `gh api` writes to PR endpoints, `gh pr edit --base` chained with a merge                                                  | `gh pr` subcommands, one per command                                                                           |
| Editing `.env*`, `packages/api-client/src/gen/`, hooks, settings                                                           | regenerate with `pnpm generate:api-client`; hooks and settings are owner edits                                 |

## Hooks

Scripts in `.claude/hooks/`, wired in `.claude/settings.json` (Claude Code) and
`.codex/config.toml` (Codex), serve both tools. The scripts and
`scripts/guardrails/agent-hook-behavior.test.mjs` are the authoritative list.

- `block-dangerous-git.mjs` refuses destructive git, any push to `dev`,
  `staging` or `main`, tag pushes, remote deletes, commands it cannot read and
  `gh api` writes to PR endpoints. It allows a raw `gh pr merge` only
  pinned to the head of a PR based on `dev` (or the one REST form); agents use
  the command of step 3; an enforcement-file PR always blocks and an agent-rules PR blocks
  until its security review line is present. It is a best-effort filter: the
  controls are the rulesets, `permissions.deny` in `.claude/settings.json` and
  the Codex rules in `scripts/agents/settings/`.
- `protect-files.mjs` blocks `.env*` writes, generated API client edits and
  agent edits to enforcement settings. `session-handoff.mjs` prints the newest
  log entries. `audit-log.mjs` logs Bash commands to `.agents-bash-audit.log`
  (credentials redacted). `verify-before-stop.mjs` sends an agent back once
  when its changes are neither pushed nor covered by a `pnpm verify:changed`
  receipt. Codex has a second hook for heavy commands ([tool-usage.md](tool-usage.md)).
- `scripts/agents/failure-budget.mjs` enforces the failure budget: after a
  test, type or lint command fails twice in a session with the same error
  lines (timings and temp paths ignored), it tells the agent to stop, report
  the raw output and a proposed fix, and wait. A pass clears the count. It
  runs only once the owner registers it in both clients:

  ```json
  // .claude/settings.json, under "hooks"
  "PostToolUseFailure": [{ "matcher": "Bash", "hooks": [{ "type": "command",
    "command": "node \"$CLAUDE_PROJECT_DIR/scripts/agents/failure-budget.mjs\"", "timeout": 10 }] }]
  // and the same entry added to the existing "PostToolUse" list with matcher "Bash"
  ```

  In `.codex/config.toml`, copy the existing `Stop` hook block, rename
  `Stop` to `PostToolUse`, add `matcher = "^Bash$"` and point its command at
  `scripts/agents/failure-budget.mjs` (same `hook_root` form, timeout 10).

- Extend the git blocklist in `DANGEROUS_PATTERNS` with a case in `agent-hook-behavior.test.mjs`.
