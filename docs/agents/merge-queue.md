# Merge queue on dev

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-28

Read this when `land.mjs` prints `BLOCKED`, `EJECTED`, `QUEUED`, `NOT MERGED` or
`NOT CONFIRMED`, or when you change the queue or its checks.

## The merge result and ejections (#4361)

The queue tests dev plus the PR, so a PR that is green on its own head can still fail there. `land.mjs` therefore computes the merge result itself with `git merge-tree --write-tree origin/dev <head>` (`scripts/agents/merge-result.mjs`, no checkout) and prints `BLOCKED` with `merge-dev.mjs` as the fix when (a) the merged tree has more than one Alembic head (`findHeadsInTree` in `merge-dev.mjs` reads a git tree, not the working directory), or (b) dev since the merge base and the PR both changed any of `apps/api/fastapi/alembic/versions/**`, `apps/api/fastapi/openapi.json`, `packages/api-client/src/gen/**`, `docs/api/routes.md` or `apps/api/fastapi/tests/endpoint_ledger_allowlist.txt` (the PR's generated copies are stale even when git merges them cleanly). It fails closed: a git error is a refusal. Both `land.mjs` and `pr-queue.mjs` also read the PR timeline (GET only): when the newest queue event is `removed_from_merge_queue` and no commit followed it, they print `EJECTED` with the failed `merge_group` run and its failed jobs instead of plain OPEN/CLEAN, and `land.mjs` is BLOCKED (read the run, fix, push, run it again; the author owns an EJECTED row in `pr-queue.mjs`). One exception: when the queue removed this head for the first time and every job that broke was ended by its time limit or stopped in a step that only fetches or sends files (`SERVICE_STEPS` in `scripts/lib/queue-ejection.mjs`), `land.mjs` prints `RETRY` and `--merge` queues the same reviewed head once more; the queue runs every required check again. An unreadable timeline is never reported as an ejection: `pr-queue.mjs` leaves it out, and `land.mjs` is BLOCKED until it can be read. A commit authored but not pushed before the removal can read as "answered": check the run by hand if a row looks wrong.

For a planned landing order, run `node scripts/agents/stack-check.mjs 123 124`.
It applies the landing tool's merge-result check to each PR in order and tries
later entries on top of the successful ones. `LANDS` describes the merge result
only. CI and reviews still run through the landing tool.

Run `node scripts/agents/migration-order.mjs 123 124` to see which files would
need a new `down_revision` in that order. It plans each Alembic versions
directory independently and carries proposed changes forward for later entries.
Rows that need manual migration review are left out of the rest of the plan.

Both commands accept refs in place of PR numbers, `--base <ref>` (default
`origin/dev`) and `--no-fetch` with local refs for offline use. They leave
branches and the checkout in place. Exit 1 means a row needs attention and
exit 2 means the command could not finish.

## Finished PRs that nobody lands

`node scripts/agents/land-ready.mjs` says what each open PR into `dev` waits for before it
can be queued. With `--apply` it queues the ready ones through `land.mjs`. It is narrower
than a person: only low and standard risk, no agent-rules path, clean records of both
reviewers for the head, no open objection, every inline conversation resolved, and no word
of a person after those records. It takes one PR with migrations or generated files at a
time and never one that changes the landing tools. Who waits for a review: `waiting.mjs`.

It stops while Staging Smoke has been red for two hours, and when its checkout has other
landing tools than `dev`: read what changed, then move the checkout by hand. What merged,
what the queue threw out and why it stopped goes to the `factory-landed` issue.

It runs by hand until the owner agrees and the lead installs
`scripts/agents/systemd/grenmet-land-ready.*` on MARCUS100 (every five minutes). To run it by
hand once it is installed: `systemctl --user start grenmet-land-ready.service`, so that two
runs never overlap.

Freeze `dev` for a release in this order:

1. On MARCUS100 write the reason into `~/.config/grenmet-factory/land-hold`. The timer then
   queues nothing more. The file stops only this timer: tell everybody else who lands.
2. A run that had started may still queue one: wait until
   `systemctl --user is-active grenmet-land-ready.service` says `inactive`.
3. The pause takes nothing out of the queue. Let what is in it merge, or open the PR and
   choose "Remove from queue". The freeze holds once the merge queue is empty.

To go on, delete the file. A head that a person removed is not queued again by itself:
push to it, or queue it by hand on GitHub.

## The queue itself (#3268)

The `merge_queue` rule from `infra/github/rulesets.json` is live on `dev` (since 13 Dec 2026), so the command of step 3 in [workflow.md](workflow.md) (Merging into dev) enqueues the PR instead of merging it (never `--auto` or `--admin`). GitHub then tests the queued PRs together on a `gh-readonly-queue/dev/...` branch: `ci-web`, `ci-api` and `ci-api-client` run on the `merge_group` event (image and suite selection in the same `affected` mode as a dev push, from the group's `base_sha..head_sha`, with whole-repo type check and tests rather than `--affected`; the PR-only guardrail steps are replaced by one range check; merge groups read the Turbo cache but never write it), and the PR merges only when that group is green. `land.mjs --merge` waits up to 9 minutes for `MERGED`; if the PR is still queued it prints `QUEUED ...` and exits 4 (`land-flow.mjs` stops there: no run record or dev wait). Run `land.mjs <num> --head <reviewed sha>` without `--merge` later: it prints `MERGED <time>` or `QUEUED`, and `--merge` on a queued PR never issues the merge command again, and a PR that was armed for auto-merge but is not in the queue is refused (exit 1) by `--merge`, which disables the auto-merge (a plain run changes nothing and prints `ARMED`), because a later push would merge unreviewed. If the queued checks failed and the PR left the queue, the `--merge` run that watched prints `NOT MERGED ...` (exit 5); a later plain run prints `READY` again: read the queue run, fix, and enqueue again. When a queue merges several PRs as one push, only the newest merge commit has a dev run: `land-flow` uses the first later dev commit with runs for the earlier ones. `land.mjs --merge` refuses to report MERGED when the merged or queued head is not the pinned head (`NOT CONFIRMED`), and `land.mjs <num> --head <sha>` does the same for a later run. The required check `Apply risk tier` runs on the PR-target event, so `.github/workflows/risk-merge-group.yml` reports it as a success for merge groups. To watch a queued PR's group, run `gh run list --event merge_group --limit 6`; `gh pr view <num> --json autoMergeRequest` stays `null` while it waits. The cloud REST form (`PUT .../merge`) may be refused by a required queue; use `gh pr merge` there until the hook and tool-usage.md say otherwise.
