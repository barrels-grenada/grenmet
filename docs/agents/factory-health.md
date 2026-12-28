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
| Whole task worktrees under `~/worktrees/grenmet` | **Moved to quarantine, not deleted** (next section). `worktree-sweep.mjs`: HEAD merged into `origin/dev`, own commits, no changed, untracked or ignored files. Any ignored file under a `private` folder blocks removal, even inside `dist` or `coverage`. Then an idle check (below) |
| Quarantined worktrees older than the retention window | Purged by the daily run: 14 days by default (`--quarantine-days`, never below 7) |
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
(not following symlinks, skipping heavy folders, capped at 60,000 entries): a
`private` folder or a secret-like name blocks removal: `.env*`, `*credential*`,
`*secret*`, `*token*`, `*adminsdk*`, `*private-key*`, `*service-account*.json`,
`.pem`, `.key`, `.p8`, `.p12`, `.pfx`, `.jks`, `.keystore`, `id_*` SSH keys,
`.npmrc`, `.netrc`. A folder past the cap blocks too ("too many files"). The same
names block anywhere outside a heavy folder.

The same rules apply to a loose ignored file that git lists directly under
`dist`, `coverage` or `build` and to every file found by walking a wholly
ignored folder: it passes only if it looks like build output (`.js .mjs .cjs
.map .css .svg .png .jpg .woff .ico .d.ts .tsbuildinfo .info`). A `.log`, `.csv`
or anything else keeps the worktree. `.json` and `.html` are not build output by
name (a `token.json` or an exported `report.html` looks the same), so they pass
only inside a folder a workspace package declares as its output: its
`package.json` `main`, `module`, `types` or `typings`, or a `tsconfig*.json`
`outDir`, names that folder (the folder name alone is not enough, and a `build`
folder at any depth is treated the same way), or, for `coverage`, the folder
holds a coverage report (`lcov.info`, `coverage-final.json` or `lcov-report`).
A block always means "keep the worktree".

Three things pass although a name or place would block them. A compiled file
(`.js`, `.d.ts` or its `.map`) in a `dist` folder that its package declares passes when its source
is still in the package's `src`, so the API client's `tokenSchema.js` does not
keep a finished worktree. The sweep does not compare the two: a change made by
hand in `dist` is not protected. It moves to quarantine with the worktree, can be
restored until the quarantine is purged, and is then gone, so make the change in the
source. `.husky/_`, the tool caches (`.mypy_cache`,
`.pytest_cache`, `.ruff_cache`, `.hypothesis`, `.content-collections`) and the
files `tsconfig.tsbuildinfo`, `next-env.d.ts` and `kubb-lock.json` pass when git
ignores them, but every secret-like name above still blocks inside a cache or hook
folder, `credentials.json` included, and so does one past the same cap. The only exception is what the type checker
writes: in `.mypy_cache` a folder, or a file ending in `.meta.json`, `.data.json`,
`.meta.ff` or `.data.ff`, may be named after a module such as `secrets`, and below
such a folder only those files pass. In every folder that is walked the name of
each folder on the way counts too, so `dist/secrets/app.js` blocks, and so does a
cache in `dist/secrets`. A plain file with the name of a cache is not a cache. A
`__pycache__` folder passes only when it holds nothing but
compiled Python, and a secret-like name there needs its `.py` source beside the folder.

## Quarantine, retention and restore

With `--apply` a worktree that passed every check is not deleted. It is moved
(a rename on the same filesystem) to
`~/.local/share/grenmet-factory/quarantine/<UTC date>/<name>` (`--quarantine-root`
to change it). Only then are the regenerable folders inside the moved copy
deleted (`node_modules`, `.venv`, `.next`, `.turbo`, `.pnpm-store`,
`ms-playwright`, at any depth). Git's own admin folder for that one worktree
(`.git/worktrees/<name>`) is copied into the entry and then removed, so git
forgets the path; other worktrees that are only temporarily missing keep their
folders (there is no repository-wide `git worktree prune`). The branch ref is never touched. If the quarantine is on another
filesystem the worktree stays where it is and the log says why.

Beside each entry the run writes `<name>.manifest.json` (original path, branch,
HEAD sha, time, host and the checks that passed). The admin copy lives inside
the entry as `.quarantine-admin/`, so no entry name can collide with it, and
names ending in `.manifest.json` or `.restored` are renamed. One line per action
is appended to `quarantine/quarantine.log`.

**Retention.** The daily run purges entries from day folders older than 14 days
(`--quarantine-days`, minimum 7; the age counts from the end of the UTC day) and
logs it. **Disk pressure.** Quarantined entries are used space, not free space:
every run reports their count and size, and the low-disk phone alert repeats the
size so the owner knows what a purge would free.

**Restore** (dependencies are not restored; run `pnpm install` afterwards):

```bash
node scripts/agents/factory-health.mjs --restore <name>            # newest entry with that name
node scripts/agents/factory-health.mjs --restore 2026-12-21/<name> # a specific day
```

It refuses, changing nothing and keeping the admin copy, if the original path
exists or if `.git/worktrees/<name>` exists again (a newer worktree reused the
name; restore under another name by hand or remove that worktree first). Otherwise
it copies the git admin folder back, moves the entry to its original path and runs
`git worktree repair`. Two manifest paths are checked first: the git admin folder
must be a normalised path directly inside the repository's `.git/worktrees/`, and
the original path must be absolute, normalised and inside the configured worktree
root (`--root`); entry names `.` and `..` are rejected.

Before quarantining, the sweep keeps (and reports) a worktree that is locked
(`git worktree lock`), whose admin folder does not point back at this exact path
(for example a `cp -r` copy, which shares the original's admin folder), or that
already holds a `.quarantine-admin` file or folder.

Only ignored (`!!`) entries under generated folders pass the sweep: any untracked,
modified, staged or renamed entry, even inside `node_modules` or `dist`, keeps the
worktree. A date-shaped folder in the quarantine that is not a real date (such as
`2026-13-45`) is never purged.

`pnpm agents:worktree-sweep --apply` (the sweep on its own) applies the same idle
gate and the same quarantine; `run()` refuses `--apply` when no gate is given.

**Empty it by hand** (only when sure; this is permanent): `rm -rf
~/.local/share/grenmet-factory/quarantine/<date>` removes one day, and removing
the whole `quarantine` folder empties it. A purge of one day never needs the
manifest, so deleting files by hand does not break the next run.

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
the mtime and lock checks, right before each quarantine move, so a session
that starts during a long run stops the removal). Anything unreadable counts as active: a git file that cannot be stat-ed (missing or unreadable) is activity, and so is a file list over 50,000 files.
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

On MARCUS200 the user manager must run
while no one is logged in (`loginctl enable-linger $USER`).

## Not done here

`~/workspace-tools/audit.py` is outside this repository, so the worktree check
uses the in-repo `worktree-sweep.mjs`. Adding the free-space line to `preflight`
and the daily status is a follow-up in those skills.
