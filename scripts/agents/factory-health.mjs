#!/usr/bin/env node
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { activityReason, defaultSh, makeGate } from "./worktree-activity.mjs";
import {
  DEFAULT_RETENTION_DAYS,
  defaultQuarantineRoot,
  MIN_RETENTION_DAYS,
  purgeQuarantine,
  quarantineStats,
  restoreWorktree,
} from "./worktree-quarantine.mjs";
import { defaultGit, run as sweep } from "./worktree-sweep.mjs";

export {
  activityReason,
  defaultSh,
  processCwds,
  processesInside,
} from "./worktree-activity.mjs";

const GB = 1024 ** 3;
const HOUR_MS = 3_600_000;
const WEEK_MS = 7 * 24 * HOUR_MS;
const ALERT_MARK = "Low disk space:";
const NUMBER = /^\d+(\.\d+)?$/u;
const ISSUE_NUMBER = /^\d+$/u;
const PERCENT_OR_GB_OR_HOURS = /pct|gb|hours|days/iu;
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
    quarantineRoot: defaultQuarantineRoot(home),
    quarantineDays: DEFAULT_RETENTION_DAYS,
    restore: null,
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
    "--quarantine-root": "quarantineRoot",
    "--quarantine-days": "quarantineDays",
    "--restore": "restore",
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
  if (out.quarantineDays < MIN_RETENTION_DAYS)
    return {
      error: `--quarantine-days must be at least ${MIN_RETENTION_DAYS}`,
    };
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

  step(report, "quarantine purge", () => {
    const { purged, keepDays } = purgeQuarantine({
      root: args.quarantineRoot,
      days: args.quarantineDays,
      now: new Date(now),
      apply: args.apply,
    });
    return {
      lines: purged.map(
        (day) =>
          `${args.apply ? "purged" : "would purge"} quarantine ${day} (older than ${keepDays} days)`
      ),
      count: purged.length,
    };
  });

  step(report, "worktrees", () => {
    const lines = [];
    // The idle check runs inside the sweep after the cheap merged/own-commit
    // checks and before `git status`, so only real candidates pay for it. The
    // /proc scan is read once, and again right before each quarantine.
    const gate = makeGate({
      idleHours: args.idleHours,
      sh,
      now,
      activity: deps.activity ?? activityReason,
    });
    const code = sweep(
      [
        ...(args.apply ? ["--apply"] : []),
        "--root",
        args.root,
        "--repo-dir",
        args.repoDir,
        "--quarantine-root",
        args.quarantineRoot,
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
export function alertLow(lowDisks, deps, host, date, held = "") {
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
  const body = `${mark}\n\n${lowDisks.map((d) => `- ${formatDisk(d)}`).join("\n")}\n\nCleanup ran first and the disk is still under the threshold.${held ? `\n\n${held}` : ""}\n\nSee docs/agents/factory-health.md.`;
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

/** One report line for the quarantine: entries, size, retention. */
export function describeQuarantine(stats, args, withPath = true) {
  const size =
    stats.bytes === null
      ? "size unknown"
      : `${(stats.bytes / GB).toFixed(2)} GB`;
  return `quarantine${withPath ? ` ${args.quarantineRoot}` : ""}: ${stats.entries} worktrees, ${size}, kept ${args.quarantineDays} days (counted as used, not free, until purged)`;
}

function restoreMain(args, deps, out) {
  const done = restoreWorktree({
    name: args.restore,
    root: args.quarantineRoot,
    repoDir: args.repoDir,
    worktreeRoots: [args.root],
    git: deps.sweepGit ?? defaultGit,
    now: new Date(deps.now),
  });
  if (!done.ok) {
    out(`restore failed: ${done.why}`);
    return 1;
  }
  out(
    `restored ${args.restore} to ${done.path}; run pnpm install there (dependency folders were removed)`
  );
  return 0;
}

// Quarantined worktrees still occupy disk until they are purged: report them,
// and the low-disk alert repeats their size.
function reportLow(args, deps, after, stamp) {
  const { out } = deps;
  const quarantine = quarantineStats(args.quarantineRoot, deps.sh);
  out(describeQuarantine(quarantine, args));
  // The Windows drive is report only: it is shown and alerted on, never cleaned.
  const low = after.filter((d) => isLow(d, args.minFreePct, args.minFreeGb));
  for (const d of low) out(`LOW ${formatDisk(d)}`);
  if (low.length > 0 && args.alert && args.apply)
    alertLow(
      low,
      deps,
      deps.host,
      stamp.slice(0, 10),
      describeQuarantine(quarantine, args, false)
    );
  else if (low.length > 0 && args.alert)
    out("dry run: the alert would be sent with --apply");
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
  if (args.restore) return restoreMain(args, full, out);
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
  reportLow(args, full, after, stamp);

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
