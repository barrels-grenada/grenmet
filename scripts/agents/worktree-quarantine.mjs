// Reversible worktree removal for the factory sweep (#3980).
//
// A merged, clean, idle worktree is not deleted. It is moved (a rename on the
// same filesystem) into <root>/<UTC date>/<name>, its regenerable heavy folders
// are removed, git forgets it with `git worktree prune`, and a manifest plus a
// copy of its git admin folder are kept beside it so `--restore` can put it
// back. Entries older than the retention window are purged by the daily run.
// The branch ref is never touched.

import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, sep } from "node:path";

/** Regenerable folders removed from a quarantined copy (and never walked). */
export const HEAVY = new Set([
  "node_modules",
  ".venv",
  ".next",
  ".turbo",
  ".pnpm-store",
  "ms-playwright",
]);

export const DAY_MS = 86_400_000;
export const MIN_RETENTION_DAYS = 7;
export const DEFAULT_RETENTION_DAYS = 14;
const DAY_DIR = /^\d{4}-\d{2}-\d{2}$/u;
const MANIFEST_SUFFIX = ".manifest.json";
const WHITESPACE = /\s+/u;
const SAFE_NAME = /^[\w.-]+$/u;

export function defaultQuarantineRoot(home = homedir()) {
  return join(home, ".local", "share", "grenmet-factory", "quarantine");
}

/** Append one line per action to the log in the quarantine root. */
export function logAction(root, action, detail, now = new Date()) {
  try {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    appendFileSync(
      join(root, "quarantine.log"),
      `${now.toISOString()} ${action} ${detail}\n`
    );
  } catch {
    // the log must never stop a quarantine or a restore
  }
}

/** Remove heavy folders at any depth inside `dir`; returns what was removed. */
export function stripHeavy(dir, { list = readdirSync, rm = rmSync } = {}) {
  const removed = [];
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries = [];
    try {
      entries = list(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const path = join(current, entry.name);
      if (!entry.isDirectory()) continue; // symlinks are never followed
      if (HEAVY.has(entry.name)) {
        rm(path, { recursive: true, force: true });
        removed.push(path);
      } else stack.push(path);
    }
  }
  return removed;
}

function uniqueEntry(dayDir, name) {
  let entry = name;
  for (let n = 1; existsSync(join(dayDir, entry)); n++) entry = `${name}-${n}`;
  return entry;
}

/**
 * Quarantine one worktree. Returns { ok: true, dest, manifest } or
 * { ok: false, why } with the worktree left exactly where it was.
 */
export function quarantineWorktree({
  dir,
  name,
  repoDir,
  root,
  git,
  host = "unknown",
  checks = [],
  now = new Date(),
  rename = renameSync,
  sameDevice = (a, b) => statSync(a).dev === statSync(b).dev,
}) {
  const head = git(dir, ["rev-parse", "HEAD"]);
  const branch = git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const gitDir = git(dir, ["rev-parse", "--absolute-git-dir"]);
  if (head.status !== 0 || gitDir.status !== 0)
    return {
      ok: false,
      why: "cannot read HEAD or git dir to write a manifest",
    };
  const day = now.toISOString().slice(0, 10);
  const dayDir = join(root, day);
  mkdirSync(dayDir, { recursive: true, mode: 0o700 });
  if (!sameDevice(dir, dayDir)) {
    const why = `quarantine ${root} is on a different filesystem; kept in place`;
    logAction(root, "kept", `${name}: ${why}`, now);
    return { ok: false, why };
  }
  const entry = uniqueEntry(dayDir, name);
  const dest = join(dayDir, entry);
  const adminCopy = join(dayDir, `${entry}.admin`);
  const manifestPath = join(dayDir, `${entry}${MANIFEST_SUFFIX}`);
  const manifest = {
    name,
    entry,
    day,
    originalPath: dir,
    repoDir,
    branch: branch.stdout || null,
    head: head.stdout,
    gitDir: gitDir.stdout,
    quarantinedAt: now.toISOString(),
    host,
    checks,
  };
  try {
    cpSync(gitDir.stdout, adminCopy, { recursive: true });
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, {
      mode: 0o600,
    });
    rename(dir, dest);
  } catch (error) {
    rmSync(adminCopy, { recursive: true, force: true });
    rmSync(manifestPath, { force: true });
    const why = `could not move into quarantine: ${error.message}`;
    logAction(root, "failed", `${name}: ${why}`, now);
    return { ok: false, why };
  }
  const removed = stripHeavy(dest);
  git(repoDir, ["worktree", "prune"]);
  logAction(
    root,
    "quarantined",
    `${name} -> ${day}/${entry} branch=${manifest.branch} head=${manifest.head.slice(0, 12)} heavy_removed=${removed.length}`,
    now
  );
  return { ok: true, dest, manifest };
}

function readManifest(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/** Day folders in the quarantine root, newest first. */
function dayDirs(root) {
  try {
    return readdirSync(root)
      .filter((n) => DAY_DIR.test(n))
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

/** Find the newest manifest for `name` (or an exact `<date>/<entry>`). */
export function findEntry(root, name) {
  const [first, second] = name.split("/");
  const wanted = second ?? first;
  if (!SAFE_NAME.test(wanted) || (second && !DAY_DIR.test(first))) return null;
  for (const day of second ? [first] : dayDirs(root)) {
    const path = join(root, day, `${wanted}${MANIFEST_SUFFIX}`);
    if (!existsSync(path)) continue;
    const manifest = readManifest(path);
    if (manifest) return { manifest, day, path };
  }
  return null;
}

/**
 * Put a quarantined worktree back: refuses if the original path exists, copies
 * the git admin folder back, moves the entry, then runs `git worktree repair`.
 * Heavy folders were removed, so run `pnpm install` afterwards.
 */
export function restoreWorktree({
  name,
  root,
  repoDir,
  git,
  now = new Date(),
  rename = renameSync,
}) {
  const found = findEntry(root, name);
  if (!found) return { ok: false, why: `no quarantined entry named ${name}` };
  const { manifest, day, path } = found;
  const src = join(root, day, manifest.entry);
  const adminCopy = join(root, day, `${manifest.entry}.admin`);
  if (!existsSync(src)) return { ok: false, why: `${src} is missing` };
  if (existsSync(manifest.originalPath))
    return {
      ok: false,
      why: `${manifest.originalPath} already exists; not overwriting`,
    };
  const common = git(repoDir, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  const allowed = join(common.stdout, "worktrees") + sep;
  if (common.status !== 0 || !manifest.gitDir.startsWith(allowed))
    return {
      ok: false,
      why: "manifest git dir is not inside this repository's worktrees folder",
    };
  try {
    if (!existsSync(manifest.gitDir))
      cpSync(adminCopy, manifest.gitDir, { recursive: true });
    mkdirSync(dirname(manifest.originalPath), { recursive: true });
    rename(src, manifest.originalPath);
  } catch (error) {
    return { ok: false, why: `could not restore: ${error.message}` };
  }
  const repaired = git(repoDir, ["worktree", "repair", manifest.originalPath]);
  rmSync(adminCopy, { recursive: true, force: true });
  rename(path, `${path}.restored`);
  logAction(
    root,
    "restored",
    `${manifest.name} <- ${day}/${manifest.entry} to ${manifest.originalPath}`,
    now
  );
  return {
    ok: repaired.status === 0,
    path: manifest.originalPath,
    why: repaired.status === 0 ? undefined : "git worktree repair failed",
  };
}

/**
 * Delete quarantined entries older than the retention window (never under 7
 * days). Age is counted from the end of the UTC day folder, so an entry is never
 * purged early. Returns the entries purged (or that would be, when !apply).
 */
export function purgeQuarantine({
  root,
  days = DEFAULT_RETENTION_DAYS,
  now = new Date(),
  apply = false,
}) {
  const keepDays = Math.max(MIN_RETENTION_DAYS, days);
  const purged = [];
  for (const day of dayDirs(root)) {
    const endOfDay = Date.parse(`${day}T00:00:00Z`) + DAY_MS;
    if (now.getTime() - endOfDay <= keepDays * DAY_MS) continue;
    const folder = join(root, day);
    purged.push(day);
    if (apply) {
      rmSync(folder, { recursive: true, force: true });
      logAction(root, "purged", `${day} (older than ${keepDays} days)`, now);
    }
  }
  return { purged, keepDays };
}

/** Number of quarantined entries and the folder size in bytes (null if unknown). */
export function quarantineStats(root, sh) {
  if (!existsSync(root)) return { entries: 0, bytes: 0 };
  let entries = 0;
  for (const day of dayDirs(root))
    entries += readdirSync(join(root, day)).filter(
      (n) =>
        !(
          n.endsWith(MANIFEST_SUFFIX) ||
          n.endsWith(".admin") ||
          n.endsWith(".restored")
        )
    ).length;
  const done = sh("du", ["-sb", root]);
  const bytes = Number(done.stdout.split(WHITESPACE)[0]);
  return {
    entries,
    bytes: done.status === 0 && Number.isFinite(bytes) ? bytes : null,
  };
}
