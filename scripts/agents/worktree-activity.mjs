// Idle checks for a task worktree: shared by factory-health.mjs and the
// worktree-sweep CLI so both apply the same gate before anything is removed.
import { spawnSync } from "node:child_process";
import { readdirSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { join, sep } from "node:path";

const DIGITS = /^\d+$/u;
const HOUR_MS = 3_600_000;

export function defaultSh(cmd, args, options = {}) {
  const done = spawnSync(cmd, args, { encoding: "utf8", ...options });
  return {
    status: done.status ?? 1,
    stdout: (done.stdout ?? "").trim(),
    stderr: (done.stderr ?? "").trim(),
  };
}

const ACTIVITY_FILE_CAP = 50_000;
const SESSION_LOCK_DIRS = [".claude", ".codex"];

// A path that cannot be stat-ed (missing or unreadable) counts as active: the
// newest mtime becomes infinite, so the caller never calls the worktree idle.
export function newestMtime(paths, stat) {
  let newest = 0;
  for (const path of paths) {
    try {
      newest = Math.max(newest, stat(path).mtimeMs);
    } catch {
      return Number.POSITIVE_INFINITY;
    }
  }
  return newest;
}

/** The idle check as a gate for the sweep: (dir, { fresh }) -> reason or null. */
export function makeGate({
  idleHours = 2,
  sh = defaultSh,
  now = Date.now(),
  activity = activityReason,
} = {}) {
  let cwds;
  return (dir, { fresh = false } = {}) => {
    if (fresh || cwds === undefined) cwds = processCwds();
    return activity(dir, idleHours * HOUR_MS, {
      sh,
      now: fresh ? Date.now() : now,
      cwds,
      files: false,
    });
  };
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
