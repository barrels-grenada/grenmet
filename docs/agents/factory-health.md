# Factory disk health

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-21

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
| Whole task worktrees under `~/worktrees/grenmet` | `worktree-sweep.mjs`: HEAD merged into `origin/dev`, own commits, no changed, untracked or ignored files. Any ignored file under a `private` folder blocks removal, even inside `dist` or `coverage`. Then an idle check (below) |
| pnpm store, only with `--prune-store` | `pnpm store prune`, skipped while any other pnpm process runs. The timer never passes this flag; run it by hand |
| uv cache | `uv cache prune`, only when over `--uv-cap-gb` (default 10) |
| Playwright `test-results` and `playwright-report` | older than 7 days and git-ignored |
| Docker | `docker image prune -f` (dangling only) and `docker builder prune --filter until=168h` |

### Order of checks and speed

A dry run over about 340 worktrees must finish in well under two minutes, so
each worktree gets the cheapest checks first and the expensive ones only if it
is still a candidate: a directory (not a symlink, not the main checkout, has a
`.git`), the same repository, own commits, `HEAD` an ancestor of `origin/dev`
(one `git fetch` and one `origin/dev` lookup per run), then the idle check, and
only then `git status`. The log prints `progress: N of M worktrees checked`
every 25 worktrees.

`git status` uses `--ignored=matching`, so `node_modules`, `.venv`, `.next`,
`.turbo`, `.pnpm-store` and `ms-playwright` are one entry each and never
listed. Those folders are not entered, and a `.env` or key file inside one is a
package's own file, not ours, so it does not block removal. The small generated
folders `dist`, `coverage` and `build` are also one entry, so they are walked
(not following symlinks, skipping heavy folders, capped at 20,000 entries): a
`private` folder or a secret-like name blocks removal: `.env*`, `*credential*`,
`*secret*`, `*service-account*.json`, `.pem`, `.key`, `.p8`, `.p12`, `.pfx`,
`.jks`, `.keystore`, `id_*` SSH keys, `.npmrc`, `.netrc`. A folder past the cap
blocks too ("too many files"). The same names block anywhere outside a heavy
folder. A loose ignored file that git lists directly under `dist`, `coverage` or
`build` (because the folder also holds tracked files) blocks unless it looks
like build output (`.js .mjs .cjs .map .css .html .json .svg .png .jpg .woff
.ico .d.ts .tsbuildinfo .info`), so a stray `.log` keeps the worktree.

### Idle check

A worktree is skipped (and the log says why) if any of these is younger than
`--idle-hours` (default 2) or true: the mtime of its git `index`, `HEAD` or
`logs/HEAD`; the newest mtime of any modified tracked or untracked, not ignored, file (`git ls-files -m -o`, so unchanged files are not stat-ed; the scheduled sweep skips this scan because the `git status` that follows keeps any worktree with a modified or untracked file anyway); a
`.claude` or `.codex` folder holding a file named like a lock (a precaution:
on 21 Dec no Claude Code or Codex session had created such a file in any
worktree, because both keep session state under `~/.claude` and `~/.codex`, so
do not rely on it; the process check is the real signal); any live process
(other than this one) whose working directory is inside it, read from
`/proc/*/cwd` (scanned once per run, and read again for that one worktree, with
the mtime and lock checks, right before each `git worktree remove`, so a session
that starts during a long run stops the removal). Anything unreadable, or over 50,000 files, counts as active.
Processes of other users cannot be read, which is why the merged and clean
checks still apply first.

It never touches source, untracked work, unique commits, Docker volumes, the
whole of `~/.cache`, private data, or another agent's recent worktree. On WSL
the Windows `C:` drive is reported and alerted on only; nothing there is deleted
without the owner.

## Log and alert

Each run appends what it did, freed and skipped to
`~/.local/state/grenmet-factory/cleanup.log` (`--log` to change it).

With `--alert`, a disk under 20% free or 50 GB free (`--min-free-pct`,
`--min-free-gb`) after cleanup posts one comment per host per day (host from the OS hostname; the home path shows as `~`) on the open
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
