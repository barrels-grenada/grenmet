# Factory disk health

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-20

`scripts/agents/factory-health.mjs` (#3980) reports free disk space on a factory
machine, frees generated files safely, and sends a phone alert when a disk runs
low. It is a dry run unless `--apply` is passed.

```bash
node scripts/agents/factory-health.mjs                # report what it would do
heavy node scripts/agents/factory-health.mjs --apply --alert
```

## What it removes (with `--apply`)

| Target | Check before removal |
| --- | --- |
| Whole task worktrees under `~/worktrees/grenmet` | `worktree-sweep.mjs`: HEAD merged into `origin/dev`, own commits, no changed, untracked or precious ignored files; also untouched for `--idle-hours` (default 2) |
| pnpm store | `pnpm store prune` (unreferenced packages only) |
| uv cache | `uv cache prune`, only when over `--uv-cap-gb` (default 10) |
| Playwright `test-results` and `playwright-report` | older than 7 days and git-ignored |
| Docker | `docker image prune -f` (dangling only) and `docker builder prune --filter until=168h` |

It never touches source, untracked work, unique commits, Docker volumes, the
whole of `~/.cache`, private data, or another agent's recent worktree. On WSL
the Windows `C:` drive is reported and alerted on only; nothing there is deleted
without the owner.

## Log and alert

Each run appends what it did, freed and skipped to
`~/.local/state/grenmet-factory/cleanup.log` (`--log` to change it).

With `--alert`, a disk under 20% free or 50 GB free (`--min-free-pct`,
`--min-free-gb`) after cleanup posts one comment per host per day on the open
`factory-landed` issue, the same phone-alert path as shared CI failures
(`alertSharedFailures` in `review-worker.mjs`). The alert is skipped, and said
so, when no such issue is open.

## Owner install steps (each machine)

Not automatic: the units live outside the repo once installed.

```bash
cd ~/grenmet && git pull --ff-only origin dev
scripts/agents/install-heavy.sh            # new heavy refusals (#2614), if not yet installed
node scripts/agents/factory-health.mjs     # dry run: read the report first
cp scripts/agents/systemd/grenmet-factory-health.* ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now grenmet-factory-health.timer
systemctl --user list-timers grenmet-factory-health.timer
```

Add `HEAVY_SLOTS` per machine as usual. On MARCUS200 the user manager must run
while no one is logged in (`loginctl enable-linger $USER`).

## Not done here

`~/workspace-tools/audit.py` is outside this repository, so the worktree check
uses the in-repo `worktree-sweep.mjs`. Adding the free-space line to `preflight`
and the daily status is a follow-up in those skills.
