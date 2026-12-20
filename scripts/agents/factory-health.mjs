#!/usr/bin/env node
// Factory disk health (#3980): report free space on the factory machines, free
// space safely, and alert when a disk runs low. Dry run unless --apply.
//
// Deletes only verified generated or ignored files:
//   - merged, clean, idle task worktrees (worktree-sweep.mjs does the checks);
//   - pnpm store entries nothing references (`pnpm store prune`);
//   - the uv cache, when it is over a size cap (`uv cache prune`);
//   - Playwright test-results / playwright-report folders git ignores, older than a week;
//   - dangling Docker images and old build cache.
// Never touches source, untracked work, Docker volumes, ~/.cache as a whole,
// private data, or anything on the Windows C: drive (report only).
//
// Usage: node scripts/agents/factory-health.mjs [--apply] [--alert]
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
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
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
const PLAYWRIGHT_DIRS = new Set(["test-results", "playwright-report"]);
const SKIP_WALK = new Set(["node_modules", ".git", ".next", ".turbo"]);

export function parseArgs(argv, home = homedir()) {
  const out = {
    apply: false,
    alert: false,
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
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--apply") out.apply = true;
    else if (arg === "--alert") out.alert = true;
    else if (valued[arg]) {
      const value = argv[++i];
      if (value === undefined) return { error: `${arg} needs a value` };
      if (PERCENT_OR_GB_OR_HOURS.test(valued[arg])) {
        if (!NUMBER.test(value)) return { error: `${arg} needs a number` };
        out[valued[arg]] = Number(value);
      } else out[valued[arg]] = value;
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

export function formatDisk(d) {
  return `${d.path}: ${(d.freeBytes / GB).toFixed(1)} GB free of ${(d.totalBytes / GB).toFixed(0)} GB (${d.freePct}%)`;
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

/** Run every step; returns the report lines. Pure of side effects when dryRun and sh is read-only. */
export function runSteps(args, deps) {
  const { sh, now, out } = deps;
  const report = [];

  step(report, "worktrees", () => {
    const lines = [];
    const idleMs = args.idleHours * HOUR_MS;
    const list = (dir) =>
      readdirSync(dir, { withFileTypes: true }).filter((e) => {
        if (!e.isDirectory()) return true;
        try {
          return now - statSync(join(dir, e.name)).mtimeMs >= idleMs;
        } catch {
          return false;
        }
      });
    const code = sweep(
      [
        ...(args.apply ? ["--apply"] : []),
        "--root",
        args.root,
        "--repo-dir",
        args.repoDir,
      ],
      { out: (l) => lines.push(l), list }
    );
    return { lines, ok: code === 0 };
  });

  step(report, "pnpm store", () => {
    if (!args.apply)
      return { skipped: "dry run: would run `pnpm store prune`" };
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
    out,
    host: deps.host ?? (process.env.HOSTNAME || "factory"),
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
