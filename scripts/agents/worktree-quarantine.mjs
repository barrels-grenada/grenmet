// Reversible worktree removal for the factory sweep (#3980).
//
// A merged, clean, idle worktree is not deleted. It is moved (a rename on the
// same filesystem) into <root>/<UTC date>/<name>, its regenerable heavy folders
// are removed, and git forgets it (only that worktree's own admin folder is
// removed, after a copy is kept inside the entry). A manifest sits beside it so
// `--restore` can put it
// back. Entries older than the retention window are purged by the daily run.
// The branch ref is never touched.

import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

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
const RESTORED_SUFFIX = ".restored";
// The copy of the worktree's git admin folder lives inside its own entry folder,
// so no other entry name can ever collide with it.
const ADMIN_DIR = ".quarantine-admin";
const RESERVED_SUFFIX = /\.(manifest\.json|restored)$/u;
const WHITESPACE = /\s+/u;
const SAFE_NAME = /^[\w.-]+$/u;
const safeName = (n) =>
  typeof n === "string" && SAFE_NAME.test(n) && n !== "." && n !== "..";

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

// A free entry name: the folder, its manifest and the spent-manifest name are all
// unused, and the name does not end in a suffix this module reserves.
function uniqueEntry(dayDir, name) {
  const taken = (entry) =>
    [
      entry,
      entry + MANIFEST_SUFFIX,
      entry + MANIFEST_SUFFIX + RESTORED_SUFFIX,
    ].some((n) => existsSync(join(dayDir, n)));
  const base = RESERVED_SUFFIX.test(name) ? `${name}-wt` : name;
  let entry = base;
  for (let n = 1; taken(entry); n++) entry = `${base}-${n}`;
  return entry;
}

function failed(root, name, why, now, keep = false) {
  logAction(root, keep ? "kept" : "failed", `${name}: ${why}`, now);
  return keep ? { ok: false, keep: true, why } : { ok: false, why };
}

/**
 * Why this worktree must stay where it is, or null: it is locked
 * (`git worktree lock`), its admin folder does not belong to this exact path
 * (a plain `cp -r` copy shares the original's admin folder), or it already holds
 * a `.quarantine-admin` entry this module would overwrite.
 */
function keepReason(dir, own, git) {
  if (existsSync(join(own, "locked")))
    return "locked worktree (git worktree lock); kept in place";
  try {
    const recorded = readFileSync(join(own, "gitdir"), "utf8").trim();
    if (realpathSync(recorded) !== realpathSync(join(dir, ".git")))
      return "git admin folder belongs to another path (a copied worktree?); kept in place";
  } catch {
    return "cannot verify that the git admin folder belongs to this path; kept in place";
  }
  const tracked = git(dir, ["ls-files", "--", ADMIN_DIR]);
  if (
    existsSync(join(dir, ADMIN_DIR)) ||
    tracked.status !== 0 ||
    tracked.stdout
  )
    return `${ADMIN_DIR} already exists in the worktree; kept in place`;
  return null;
}

/** This worktree's own admin folder, only if git reports it under <common>/worktrees/. */
function ownAdminDir(git, repoDir, gitDir) {
  const common = git(repoDir, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  if (common.status !== 0) return null;
  const own = resolve(gitDir);
  return insideWorktreesFolder(common.stdout, own) ? own : null;
}

/** True for an absolute, already normalised path strictly inside one of `roots`. */
function underAnyRoot(path, roots) {
  if (typeof path !== "string" || !isAbsolute(path) || resolve(path) !== path)
    return false;
  return roots.some((root) => {
    const rel = relative(resolve(root), path);
    return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
  });
}

/** True when `path` is strictly inside <common>/worktrees/ (normalised, with a separator boundary). */
function insideWorktreesFolder(common, path) {
  const base = resolve(common, "worktrees");
  const rel = relative(base, resolve(path));
  return (
    rel !== "" &&
    !rel.startsWith("..") &&
    !isAbsolute(rel) &&
    !rel.includes(sep)
  );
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
  copy = cpSync,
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
  const own = ownAdminDir(git, repoDir, gitDir.stdout);
  if (!own)
    return failed(
      root,
      name,
      "git admin folder is not under this repository's worktrees folder; kept in place",
      now
    );
  const kept = keepReason(dir, own, git);
  if (kept) return failed(root, name, kept, now, true);
  const adminCopy = join(dest, ADMIN_DIR);
  try {
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, {
      mode: 0o600,
    });
    rename(dir, dest);
  } catch (error) {
    rmSync(manifestPath, { force: true });
    return failed(
      root,
      name,
      `could not move into quarantine: ${error.message}`,
      now
    );
  }
  // Keep git's admin folder for this worktree (small: HEAD, index, logs) inside
  // the entry, then remove only that folder so other worktrees that are missing
  // for a while keep theirs. Both steps use paths git itself reported.
  try {
    copy(own, adminCopy, { recursive: true });
  } catch (error) {
    rmSync(adminCopy, { recursive: true, force: true }); // the partial copy made here
    rmSync(manifestPath, { force: true });
    const why = `could not copy the git admin folder: ${error.message}`;
    try {
      rename(dest, dir);
    } catch (moveError) {
      return failed(
        root,
        name,
        `${why}; and could not move it back, the worktree is now at ${dest}: ${moveError.message}`,
        now
      );
    }
    return failed(root, name, why, now);
  }
  rmSync(own, { recursive: true, force: true });
  const removed = stripHeavy(dest);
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

/** Start of a UTC day folder in ms, or null when it is not a real calendar date. */
function dayStart(day) {
  const ms = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === day
    ? ms
    : null;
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
  if (!safeName(wanted) || (second && !DAY_DIR.test(first))) return null;
  for (const day of second ? [first] : dayDirs(root)) {
    const path = join(root, day, `${wanted}${MANIFEST_SUFFIX}`);
    if (!existsSync(path)) continue;
    const manifest = readManifest(path);
    if (manifest) return { manifest, day, path };
  }
  return null;
}

/**
 * Put a quarantined worktree back. Refuses (changing nothing, keeping the admin
 * copy) if the original path exists or if git's admin folder for that name
 * exists again (a newer worktree may have reused it). Otherwise copies the admin
 * folder back, moves the entry, then runs `git worktree repair`. Heavy folders
 * were removed, so run `pnpm install` afterwards.
 */
export function restoreWorktree({
  name,
  root,
  repoDir,
  git,
  worktreeRoots = [],
  now = new Date(),
  rename = renameSync,
}) {
  const found = findEntry(root, name);
  if (!found) return { ok: false, why: `no quarantined entry named ${name}` };
  const { manifest, day, path } = found;
  if (!safeName(manifest.entry))
    return { ok: false, why: "manifest entry name is not a plain folder name" };
  const src = join(root, day, manifest.entry);
  const adminCopy = join(src, ADMIN_DIR);
  if (!(existsSync(src) && existsSync(adminCopy)))
    return { ok: false, why: `${src} or its admin copy is missing` };
  if (!underAnyRoot(manifest.originalPath, worktreeRoots))
    return {
      ok: false,
      why: "manifest original path is not an absolute, normalised path under a configured worktree root",
    };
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
  if (
    common.status !== 0 ||
    !insideWorktreesFolder(common.stdout, manifest.gitDir)
  )
    return {
      ok: false,
      why: "manifest git dir is not inside this repository's worktrees folder",
    };
  const gitDir = resolve(manifest.gitDir);
  if (existsSync(gitDir))
    return {
      ok: false,
      why:
        gitDir +
        " already exists (a newer worktree reused the name); not overwriting, admin copy kept",
    };
  try {
    cpSync(adminCopy, gitDir, { recursive: true });
  } catch (error) {
    rmSync(gitDir, { recursive: true, force: true }); // the copy this call just made
    return { ok: false, why: `could not restore: ${error.message}` };
  }
  try {
    mkdirSync(dirname(manifest.originalPath), { recursive: true });
    rename(src, manifest.originalPath);
  } catch (error) {
    // undo only what this call created: the admin folder it just copied back
    rmSync(gitDir, { recursive: true, force: true });
    return { ok: false, why: `could not restore: ${error.message}` };
  }
  // The copy now sitting in the restored worktree is the one quarantine put there.
  rmSync(join(manifest.originalPath, ADMIN_DIR), {
    recursive: true,
    force: true,
  });
  const repaired = git(repoDir, ["worktree", "repair", manifest.originalPath]);
  rename(path, path + RESTORED_SUFFIX);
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
    const start = dayStart(day);
    if (start === null) continue; // date-shaped but not a real date: never delete
    const endOfDay = start + DAY_MS;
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
      (n) => !(n.endsWith(MANIFEST_SUFFIX) || n.endsWith(RESTORED_SUFFIX))
    ).length;
  const done = sh("du", ["-sb", root]);
  const bytes = Number(done.stdout.split(WHITESPACE)[0]);
  return {
    entries,
    bytes: done.status === 0 && Number.isFinite(bytes) ? bytes : null,
  };
}
