#!/usr/bin/env node
// Factory disk health (#3980): report free space on the factory machines, free
// space safely, and alert when a disk runs low. Dry run unless --apply.
//
// Deletes only verified generated or ignored files:
//   - merged, clean, idle task worktrees (worktree-sweep.mjs does the checks);
//   - with --prune-store only (never scheduled): `pnpm store prune`, when no other pnpm runs;
//   - the uv cache, when it is over a size cap (`uv cache prune`);
//   - Playwright test-results / playwright-report folders git ignores, older than a week;
//   - dangling Docker images and old build cache.
// Never touches source, untracked work, Docker volumes, ~/.cache as a whole,
// private data, or anything on the Windows C: drive (report only).
//
// Usage: node scripts/agents/factory-health.mjs [--apply] [--alert] [--prune-store]
//          [--root <worktrees dir>] [--repo-dir <main checkout>]
//          [--min-free-pct 20] [--min-free-gb 50] [--uv-cap-gb 10]
//          [--log <file>] [--idle-hours 2]
// Run it through heavy (see docs/agents/factory-health.md).

import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { run as sweep } from "./worktree-sweep.mjs";

const GB = 1024 ** 3;
const HOUR_MS = 3_600_000;
const WEEK_MS = 7 * 24 * HOUR_MS;
const ALERT_MARK = "Low disk space:";
const NUMBER = /^\d+(\.\d+)?$/u;
const ISSUE_NUMBER = /^\d+$/u;
const PERCENT_OR_GB_OR_HOURS = /pct|gb|hours/iu;
const WHITESPACE = /\s+/u;
const DIGITS = /^\d+$/u;
const PNPM_ARG = /(^|\/)pnpm(\.c?js)?$/u;
const PLAYWRIGHT_DIRS = new Set(["test-results", "playwright-report"]);
const SKIP_WALK = new Set(["node_modules", ".git", ".next", ".turbo"]);

function setValue(out, key, arg, value) {
  if (value === undefined) return `${arg} needs a value`;
  if (!PERCENT_OR_GB_OR_HOURS.test(key)) {
    out[key] = value;
    return null;
  }
  if (!NUMBER.test(value)) return `${arg} needs a number`;
  out[key] = Number(value);
  return null;
}

export function parseArgs(argv, home = homedir()) {
  const out = {
    apply: false,
    alert: false,
    pruneStore: false,
    root: join(home, "worktrees", "grenmet"),
    repoDir: join(home, "grenmet"),
    minFreePct: 20,
    minFreeGb: 50,
    uvCapGb: 10,
    idleHours: 2,
    log: join(home, ".local", "state", "grenmet-factory", "cleanup.log"),
  };
  const valued = {
    "--root": "root",
    "--repo-dir": "repoDir",
    "--log": "log",
    "--min-free-pct": "minFreePct",
    "--min-free-gb": "minFreeGb",
    "--uv-cap-gb": "uvCapGb",
    "--idle-hours": "idleHours",
  };
  const flags = {
    "--apply": "apply",
    "--alert": "alert",
    "--prune-store": "pruneStore",
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (flags[arg]) out[flags[arg]] = true;
    else if (valued[arg]) {
      const value = argv[++i];
      const bad = setValue(out, valued[arg], arg, value);
      if (bad) return { error: bad };
    } else return { error: `unknown argument ${arg}` };
  }
  return out;
}

/** Parse `df -P -B1 <path>` output into { path, totalBytes, freeBytes, freePct }. */
export function parseDf(text, path) {
  const line = text.trim().split("\n").at(-1) ?? "";
  const cols = line.trim().split(WHITESPACE);
  const total = Number(cols[1]);
  const free = Number(cols[3]);
  if (!(total > 0) || Number.isNaN(free)) return null;
  return {
    path,
    totalBytes: total,
    freeBytes: free,
    freePct: Math.round((free / total) * 1000) / 10,
  };
}

/** A disk is low when it is under either threshold (20% free or 50 GB, per #3980). */
export function isLow(disk, minPct, minGb) {
  return disk.freePct < minPct || disk.freeBytes < minGb * GB;
}

/** Disk line for logs and the public alert: the home path is shown as `~`. */
export function formatDisk(d, home = homedir()) {
  const path = d.path === home ? "~" : d.path;
  return `${path}: ${(d.freeBytes / GB).toFixed(1)} GB free of ${(d.totalBytes / GB).toFixed(0)} GB (${d.freePct}%)`;
}

export function defaultSh(cmd, args, options = {}) {
  const done = spawnSync(cmd, args, { encoding: "utf8", ...options });
  return {
    status: done.status ?? 1,
    stdout: (done.stdout ?? "").trim(),
    stderr: (done.stderr ?? "").trim(),
  };
}

function readDisk(sh, path) {
  if (!existsSync(path)) return null;
  const done = sh("df", ["-P", "-B1", path]);
  return done.status === 0 ? parseDf(done.stdout, path) : null;
}

/** Disks to watch: this machine's root and, under WSL, the Windows C: drive (report only). */
export function diskPaths(exists = existsSync, home = homedir()) {
  const paths = [home];
  if (exists("/mnt/c")) paths.push("/mnt/c");
  return paths;
}

function dirBytes(sh, path) {
  const done = sh("du", ["-sb", path]);
  const n = Number(done.stdout.split(WHITESPACE)[0]);
  return done.status === 0 && Number.isFinite(n) ? n : null;
}

/** Playwright output folders, older than a week, that git ignores. */
export function staleReports(
  repoDirs,
  { sh = defaultSh, now = Date.now(), list = readdirSync, stat = statSync } = {}
) {
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 4) return;
    let entries;
    try {
      entries = list(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || SKIP_WALK.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (PLAYWRIGHT_DIRS.has(entry.name)) {
        const old = now - stat(full).mtimeMs > WEEK_MS;
        const ignored =
          sh("git", ["-C", dir, "check-ignore", "-q", full]).status === 0;
        if (old && ignored) found.push(full);
      } else walk(full, depth + 1);
    }
  };
  for (const repo of repoDirs) walk(repo, 0);
  return found;
}

function step(report, name, fn) {
  try {
    report.push({ step: name, ...fn() });
  } catch (error) {
    report.push({ step: name, skipped: `failed: ${error.message}` });
  }
}

const ACTIVITY_FILE_CAP = 50_000;
const SESSION_LOCK_DIRS = [".claude", ".codex"];

function newestMtime(paths, stat) {
  let newest = 0;
  for (const path of paths) {
    try {
      newest = Math.max(newest, stat(path).mtimeMs);
    } catch {
      // a file that vanished while scanning is not activity
    }
  }
  return newest;
}

/**
 * Working directories of every readable live process (other than this one), as
 * { pid, cwd }, or null when /proc cannot be listed. Read once per run and
 * shared by every worktree check, so 340 worktrees cost one /proc scan.
 */
export function processCwds(procRoot = "/proc", ownPid = process.pid) {
  let pids;
  try {
    pids = readdirSync(procRoot).filter((n) => DIGITS.test(n));
  } catch {
    return null;
  }
  const found = [];
  for (const pid of pids) {
    if (Number(pid) === ownPid) continue;
    try {
      found.push({ pid, cwd: readlinkSync(join(procRoot, pid, "cwd")) });
    } catch {
      // other users' processes and exited ones: cannot be read, cannot be ours
    }
  }
  return found;
}

/** Live processes (other than this one) whose working directory is inside `dir`. */
export function processesInside(
  dir,
  procRoot = "/proc",
  ownPid = process.pid,
  cwds = processCwds(procRoot, ownPid)
) {
  let real;
  try {
    real = realpathSync(dir);
  } catch {
    return ["unreadable"];
  }
  if (cwds === null) return ["process list unreadable"];
  return cwds
    .filter(({ cwd }) => cwd === real || cwd.startsWith(real + sep))
    .map(({ pid }) => pid);
}

/**
 * Why a worktree must be skipped, or null when it is idle. Checks: git index,
 * HEAD and logs/HEAD age; newest modified tracked or untracked (not ignored)
 * file (`ls-files -m -o`: only files that differ from the index are stat-ed, and
 * ignored folders are never entered); any
 * process with its working directory inside; a .claude/.codex session lock.
 * Anything unreadable counts as active.
 */
export function activityReason(
  dir,
  idleMs,
  {
    sh = defaultSh,
    now = Date.now(),
    stat = statSync,
    procRoot = "/proc",
    list = readdirSync,
    cwds,
    files: checkFiles = true,
  } = {}
) {
  const gitDir = sh("git", ["-C", dir, "rev-parse", "--absolute-git-dir"]);
  if (gitDir.status !== 0 || !gitDir.stdout) return "git dir unreadable";
  const gitNewest = newestMtime(
    ["index", "HEAD", join("logs", "HEAD")].map((f) => join(gitDir.stdout, f)),
    stat
  );
  if (now - gitNewest < idleMs)
    return "git index, HEAD or reflog changed recently";
  for (const name of SESSION_LOCK_DIRS) {
    let entries = [];
    try {
      entries = list(join(dir, name));
    } catch {
      continue;
    }
    if (entries.some((e) => String(e.name ?? e).includes("lock")))
      return `${name} session lock present`;
  }
  const pids = processesInside(dir, procRoot, process.pid, cwds);
  if (pids.length > 0)
    return `process ${pids.slice(0, 3).join(", ")} is running inside`;
  // Last and optional: the sweep passes `files: false` because its `git status`
  // runs next and keeps any worktree with a modified or untracked file anyway.
  if (!checkFiles) return null;
  const files = sh(
    "git",
    ["-C", dir, "ls-files", "-m", "-o", "--exclude-standard", "-z"],
    {
      maxBuffer: 256 * 1024 * 1024,
    }
  );
  if (files.status !== 0) return "file list unreadable";
  const names = files.stdout.split("\0").filter(Boolean);
  if (names.length > ACTIVITY_FILE_CAP) return "too many files to check";
  if (
    now -
      newestMtime(
        names.map((n) => join(dir, n)),
        stat
      ) <
    idleMs
  )
    return "a tracked or untracked file changed recently";
  return null;
}

/** True when another pnpm process is running (scans /proc cmdlines). */
export function pnpmRunning(procRoot = "/proc", ownPid = process.pid) {
  try {
    for (const pid of readdirSync(procRoot).filter((n) => DIGITS.test(n))) {
      if (Number(pid) === ownPid) continue;
      try {
        const argv = readFileSync(join(procRoot, pid, "cmdline"), "utf8").split(
          "\0"
        );
        if (argv.some((a) => PNPM_ARG.test(a))) return true;
      } catch {
        // exited meanwhile
      }
    }
  } catch {
    return true; // cannot tell: assume busy
  }
  return false;
}

/** Run every step; returns the report lines. Pure of side effects when dryRun and sh is read-only. */
export function runSteps(args, deps) {
  const { sh, now, out } = deps;
  const report = [];

  step(report, "worktrees", () => {
    const lines = [];
    const idleMs = args.idleHours * HOUR_MS;
    // The idle check runs inside the sweep after the cheap merged/own-commit
    // checks and before `git status`, so only real candidates pay for it. The
    // /proc scan is read once, on first use.
    let cwds;
    const gate = (dir, { fresh = false } = {}) => {
      if (fresh) cwds = processCwds();
      cwds ??= processCwds();
      return (deps.activity ?? activityReason)(dir, idleMs, {
        sh,
        now: fresh ? Date.now() : now,
        cwds,
        files: false,
      });
    };
    const code = sweep(
      [
        ...(args.apply ? ["--apply"] : []),
        "--root",
        args.root,
        "--repo-dir",
        args.repoDir,
      ],
      {
        // Progress goes out at once so a human sees a long run moving; the
        // verdict lines wait for the report.
        out: (l) => (l.startsWith("progress:") ? out(l) : lines.push(l)),
        gate,
        git: deps.sweepGit,
        base: deps.sweepBase,
      }
    );
    return { lines, ok: code === 0 };
  });

  step(report, "pnpm store", () => {
    if (!args.pruneStore)
      return {
        skipped:
          "not requested: pass --prune-store to run `pnpm store prune` (never scheduled)",
      };
    if (!args.apply)
      return { skipped: "dry run: would run `pnpm store prune`" };
    if ((deps.pnpmRunning ?? pnpmRunning)())
      return { skipped: "another pnpm process is running" };
    const done = sh("pnpm", ["store", "prune"]);
    return { ok: done.status === 0, lines: [done.stdout.split("\n").at(-1)] };
  });

  step(report, "uv cache", () => {
    const dir = sh("uv", ["cache", "dir"]);
    if (dir.status !== 0 || !dir.stdout)
      return { skipped: "uv not installed or cache dir unknown" };
    const size = dirBytes(sh, dir.stdout);
    if (size === null) return { skipped: `cannot size ${dir.stdout}` };
    const label = `uv cache ${(size / GB).toFixed(1)} GB (cap ${args.uvCapGb} GB)`;
    if (size <= args.uvCapGb * GB)
      return { lines: [`${label}: under the cap`] };
    if (!args.apply)
      return { lines: [`${label}: would run \`uv cache prune\``] };
    const done = sh("uv", ["cache", "prune"]);
    return { ok: done.status === 0, lines: [`${label}: pruned`] };
  });

  step(report, "playwright output", () => {
    const stale = staleReports([args.repoDir, args.root], { sh, now });
    if (!args.apply)
      return {
        lines: stale.map((p) => `would remove ${p}`),
        count: stale.length,
      };
    const lines = [];
    for (const path of stale) {
      const done = sh("rm", ["-r", "--", path]);
      lines.push(
        `${done.status === 0 ? "removed" : "could not remove"} ${path}`
      );
    }
    return { lines, count: stale.length };
  });

  step(report, "docker", () => {
    if (sh("docker", ["info"]).status !== 0)
      return { skipped: "docker not available" };
    if (!args.apply)
      return {
        lines: [
          "would run `docker image prune -f` (dangling only) and `docker builder prune -f --filter until=168h`; volumes are never pruned",
        ],
      };
    const images = sh("docker", ["image", "prune", "-f"]);
    const builder = sh("docker", [
      "builder",
      "prune",
      "-f",
      "--filter",
      "until=168h",
    ]);
    return {
      ok: images.status === 0 && builder.status === 0,
      lines: [
        images.stdout.split("\n").at(-1),
        builder.stdout.split("\n").at(-1),
      ],
    };
  });

  for (const r of report) {
    out(`[${r.step}]${r.skipped ? ` skipped: ${r.skipped}` : ""}`);
    for (const l of r.lines ?? []) if (l) out(`  ${l}`);
  }
  return report;
}

/** Phone alert: a comment on the open factory-landed issue, once per host per day. */
export function alertLow(lowDisks, deps, host, date) {
  const { sh, out } = deps;
  const mark = `${ALERT_MARK} ${host} ${date}`;
  const listed = sh("gh", [
    "issue",
    "list",
    "--repo",
    "barrels-grenada/grenmet",
    "--state",
    "open",
    "--label",
    "factory-landed",
    "--limit",
    "1",
    "--json",
    "number",
    "--jq",
    ".[0].number // empty",
  ]);
  if (listed.status !== 0 || !ISSUE_NUMBER.test(listed.stdout)) {
    out("no open factory-landed issue: no phone alert sent");
    return false;
  }
  const seen = sh("gh", [
    "issue",
    "view",
    listed.stdout,
    "--repo",
    "barrels-grenada/grenmet",
    "--json",
    "comments",
    "--jq",
    ".comments[].body",
  ]);
  if (seen.stdout.includes(mark)) {
    out(`already alerted today (${mark})`);
    return true;
  }
  const body = `${mark}\n\n${lowDisks.map((d) => `- ${formatDisk(d)}`).join("\n")}\n\nCleanup ran first and the disk is still under the threshold. See docs/agents/factory-health.md.`;
  const done = sh(
    "gh",
    [
      "issue",
      "comment",
      listed.stdout,
      "--repo",
      "barrels-grenada/grenmet",
      "--body-file",
      "-",
    ],
    { input: body }
  );
  out(done.status === 0 ? `alert sent on #${listed.stdout}` : "alert failed");
  return done.status === 0;
}

export function main(argv, deps = {}) {
  const args = parseArgs(argv);
  if (args.error) {
    console.error(args.error);
    return 2;
  }
  const lines = [];
  const real = deps.out ?? ((l) => console.log(l));
  const out = (l) => {
    lines.push(l);
    real(l);
  };
  const full = {
    sh: deps.sh ?? defaultSh,
    now: deps.now ?? Date.now(),
    activity: deps.activity,
    sweepBase: deps.sweepBase,
    sweepGit: deps.sweepGit,
    pnpmRunning: deps.pnpmRunning,
    out,
    host: deps.host ?? (hostname() || "factory"),
    paths: deps.paths ?? diskPaths(),
  };
  const stamp = new Date(full.now).toISOString();
  out(
    `factory-health ${stamp} ${args.apply ? "APPLY" : "dry run"} on ${full.host}`
  );

  const before = full.paths.map((p) => readDisk(full.sh, p)).filter(Boolean);
  for (const d of before) out(`before ${formatDisk(d)}`);
  runSteps(args, full);
  const after = full.paths.map((p) => readDisk(full.sh, p)).filter(Boolean);
  for (const d of after) {
    const was = before.find((b) => b.path === d.path);
    const freed = was ? d.freeBytes - was.freeBytes : 0;
    out(
      `after  ${formatDisk(d)}${args.apply ? `, freed ${(freed / GB).toFixed(2)} GB` : ""}`
    );
  }
  // The Windows drive is report only: it is shown and alerted on, never cleaned.
  const low = after.filter((d) => isLow(d, args.minFreePct, args.minFreeGb));
  for (const d of low) out(`LOW ${formatDisk(d)}`);
  if (low.length > 0 && args.alert && args.apply)
    alertLow(low, full, full.host, stamp.slice(0, 10));
  else if (low.length > 0 && args.alert)
    out("dry run: the alert would be sent with --apply");

  try {
    mkdirSync(dirname(args.log), { recursive: true });
    appendFileSync(args.log, `${lines.join("\n")}\n`);
  } catch (error) {
    console.error(`could not write the log ${args.log}: ${error.message}`);
  }
  return 0;
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
)
  process.exit(main(process.argv.slice(2)));
