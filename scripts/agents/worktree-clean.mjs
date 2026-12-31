#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import {
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
} from "node:fs";
// Preview finished Claude worktrees; remove one explicitly selected safe target.
// `--merged [--apply]` sweeps every merged worktree (preview unless --apply).
// The default scope is <main>/.claude/worktrees; --root selects one verified
// manual worktree directory (for example ~/worktrees/grenmet) instead.
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { GRENMET_REPO } from "../lib/repo.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const DIGITS = /^\d+$/u;
const BASE = "refs/remotes/origin/dev";
const GENERATED = new Set([
  "node_modules",
  ".venv",
  ".pnpm-store",
  ".turbo",
  ".next",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  "coverage",
]);

function git(root, args) {
  const result = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0)
    throw new Error(`git ${args[0]} could not verify worktree safety`);
  return result.stdout;
}

export function worktrees(root) {
  const entries = [];
  let entry = {};
  for (const field of git(root, [
    "worktree",
    "list",
    "--porcelain",
    "-z",
  ]).split("\0")) {
    if (!field) {
      if (entry.path) entries.push(entry);
      entry = {};
    } else if (field.startsWith("worktree ")) entry.path = field.slice(9);
    else if (field.startsWith("HEAD ")) entry.head = field.slice(5);
    else if (field.startsWith("branch ")) entry.branch = field.slice(7);
    else if (field === "locked" || field.startsWith("locked "))
      entry.locked = true;
    else if (field === "prunable" || field.startsWith("prunable "))
      entry.prunable = true;
  }
  return entries;
}

function inside(root, path) {
  const child = relative(root, path);
  return (
    child !== "" &&
    child !== ".." &&
    !child.startsWith(`..${sep}`) &&
    !isAbsolute(child)
  );
}

const OCTAL = /\\([0-7]{3})/gu;
const USER_MANAGER =
  /^0::\/user\.slice\/user-\d+\.slice\/user@\d+\.service\/init\.scope$/mu;

function unescapeMount(text) {
  return text.replace(OCTAL, (_, code) =>
    String.fromCharCode(Number.parseInt(code, 8))
  );
}

function parseMountinfo(text) {
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [id, parent, dev, root, mount] = line.split(" ");
      return {
        id,
        parent,
        dev,
        root: unescapeMount(root),
        mount: unescapeMount(mount),
      };
    });
}

export function deviceName(dev) {
  // Linux's dev_t layout, written with arithmetic (no bitwise operators).
  const high = dev / 4294967296n;
  const major = ((dev / 256n) % 4096n) + (high - (high % 4096n));
  const mid = dev / 4096n;
  const minor = (dev % 256n) + (mid - (mid % 256n));
  return `${major}:${minor}`;
}

function related(a, b) {
  return a === b || inside(a, b) || inside(b, a);
}

// Why a process whose cwd cannot be read is provably not inside `target`, or
// null when we cannot prove it (the caller then fails closed).
//  - The systemd user manager chdirs to "/" and runs no user commands.
//  - A process in another mount namespace (a container) reaches the worktree
//    only through a mount of the same device whose root contains or lies
//    inside the worktree's path on that device.
// A same-namespace process that cannot be inspected is never excused.
function provablySafe(procRoot, name, target) {
  try {
    const cgroup = readFileSync(join(procRoot, name, "cgroup"), "utf8");
    if (USER_MANAGER.test(cgroup.trim())) return true;
    if (!target) return false;
    const theirs = parseMountinfo(
      readFileSync(join(procRoot, name, "mountinfo"), "utf8")
    );
    const ours = parseMountinfo(
      readFileSync(join(procRoot, "self", "mountinfo"), "utf8")
    );
    const mine = ours.find((item) => item.mount === "/");
    const other = theirs.find((item) => item.mount === "/");
    if (
      !(mine && other) ||
      (mine.id === other.id && mine.parent === other.parent)
    )
      return false;
    const path = realpathSync(target);
    const dev = deviceName(statSync(path, { bigint: true }).dev);
    const holder = ours
      .filter(
        (item) =>
          item.dev === dev && (item.mount === path || inside(item.mount, path))
      )
      .sort((x, y) => y.mount.length - x.mount.length)[0];
    if (!holder) return false;
    const onDevice = resolve(holder.root, relative(holder.mount, path) || ".");
    return !theirs.some(
      (item) => item.dev === dev && related(item.root, onDevice)
    );
  } catch {
    return false;
  }
}

export function processDirectories(
  procRoot = "/proc",
  { target, read = readlinkSync } = {}
) {
  if (!process.getuid) throw new Error("Process inspection requires Linux");
  const directories = [];
  for (const name of readdirSync(procRoot)) {
    if (!DIGITS.test(name)) continue;
    try {
      const processPath = join(procRoot, name);
      if (statSync(processPath).uid !== process.getuid()) continue;
      directories.push(read(join(processPath, "cwd")));
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ESRCH") continue;
      const denied = error.code === "EACCES" || error.code === "EPERM";
      // The uid check ran first, so an unreadable process is ours: fail closed
      // unless it is provably elsewhere.
      if (denied && provablySafe(procRoot, name, target)) continue;
      throw new Error(`Cannot verify whether process ${name} owns a worktree`);
    }
  }
  return directories;
}

// An explicitly selected manual root: absolute, not a symlink, a directory,
// and neither inside nor containing the main checkout, so it cannot widen the
// scope to the main checkout or its managed worktrees.
export function manualRoot(root, candidate) {
  if (!candidate) throw new Error("--root must not be empty");
  if (!isAbsolute(candidate))
    throw new Error("--root must be an absolute path");
  const main = realpathSync(root);
  const path = realpathSync(candidate);
  if (path !== resolve(candidate))
    throw new Error("--root must not be reached through a symlink");
  if (!statSync(path).isDirectory())
    throw new Error("--root must be a directory");
  if (path === main || inside(path, main) || inside(main, path))
    throw new Error(
      "--root must be outside the main checkout and must not contain it"
    );
  return path;
}

export function inspectWorktree(
  root,
  entry,
  directories = processDirectories,
  { allowed: selected } = {}
) {
  const blocked = (reason) => ({ ...entry, eligible: false, reason });
  try {
    const main = realpathSync(root);
    const allowed = selected ?? join(main, ".claude", "worktrees");
    const path = realpathSync(entry.path);
    // A symlinked management directory or target cannot widen the removal scope.
    if (
      realpathSync(allowed) !== allowed ||
      !inside(allowed, path) ||
      resolve(entry.path) !== path
    )
      return blocked(
        selected
          ? "Outside the selected --root directory or reached through a symlink"
          : "Outside the canonical .claude/worktrees directory or reached through a symlink"
      );
    if (entry.locked)
      return blocked(
        "Worktree is locked; its owner must confirm it is finished"
      );
    if (entry.prunable)
      return blocked("Registration needs repair before cleanup");
    const head = git(path, ["rev-parse", "HEAD"]).trim();
    if (head !== entry.head)
      return blocked("Worktree revision changed during inspection");
    const merged = spawnSync(
      "git",
      ["merge-base", "--is-ancestor", head, BASE],
      { cwd: root, encoding: "utf8", timeout: 60_000 }
    );
    if (merged.status !== 0)
      return blocked(
        "Worktree commit is not verified as merged into origin/dev"
      );
    for (const item of git(path, [
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
      "--ignored=matching",
    ])
      .split("\0")
      .filter(Boolean)) {
      if (!item.startsWith("!! "))
        return blocked("Tracked changes or untracked files need preservation");
      const ignored = item.slice(3);
      if (!ignored.split("/").some((part) => GENERATED.has(part)))
        return blocked(`Ignored data needs preservation: ${ignored}`);
    }
    for (const cwd of directories())
      if (cwd === path || inside(path, cwd))
        return blocked("A running process is using this worktree");
    return {
      ...entry,
      eligible: true,
      reason: "Merged, clean, unlocked, and no running process found",
    };
  } catch (error) {
    return blocked(error.message);
  }
}

export function removeWorktree(
  root,
  target,
  directories = processDirectories,
  options = {}
) {
  const path = resolve(target);
  const entry = worktrees(root).find((item) => resolve(item.path) === path);
  if (!entry) throw new Error("Target is not a registered worktree");
  const first = inspectWorktree(root, entry, directories, options);
  if (!first.eligible) throw new Error(first.reason);
  // Re-read registration and all checks immediately before the normal Git removal.
  const latest = worktrees(root).find((item) => resolve(item.path) === path);
  if (!latest || latest.head !== entry.head || latest.branch !== entry.branch)
    throw new Error("Worktree registration changed; inspect it again");
  const final = inspectWorktree(root, latest, directories, options);
  if (!final.eligible) throw new Error(final.reason);
  git(root, ["worktree", "remove", "--", path]);
  return { path, removed: true, branchRetained: entry.branch ?? null };
}

// ---- Merged-worktree cleanup (#2402) -------------------------------------
// Used by `land.mjs --merge` right after a merge and by `--merged` below. A
// worktree is removed only when every check passes; any doubt keeps it. Git is
// never forced (`worktree remove` and `branch -d`, never --force or -D), and
// remote branches are never touched.
const RECENT_MS = 2 * 60 * 60 * 1000;
const PROTECTED_BRANCHES = new Set(["dev", "staging", "main"]);
const CREDENTIAL_NAME =
  /^(\.env.*|\.netrc|\.npmrc|\.pypirc|id_(rsa|dsa|ecdsa|ed25519)|credentials.*|.*\.(pem|key|p12|pfx|keystore)|.*service[-_]?account.*\.json|.*secret.*)$/iu;

export function defaultGh(args) {
  const result = spawnSync("gh", args, {
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return { status: result.status ?? 1, stdout: result.stdout ?? "" };
}

function branchName(entry) {
  return entry.branch?.startsWith("refs/heads/")
    ? entry.branch.slice("refs/heads/".length)
    : null;
}

// Pull requests for a branch: null when GitHub cannot be asked.
function pullsFor(gh, repo, branch) {
  const result = gh([
    "pr",
    "list",
    "--repo",
    repo,
    "--head",
    branch,
    "--state",
    "all",
    "--json",
    "number,state,headRefOid",
    "--limit",
    "50",
  ]);
  if (result.status !== 0) return null;
  try {
    const pulls = JSON.parse(result.stdout);
    return Array.isArray(pulls) ? pulls : null;
  } catch {
    return null;
  }
}

// Newest file mtime (ms) outside generated directories; symlinks are not followed.
function newestMtime(dir) {
  let newest = 0;
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    if (
      item.name === ".git" ||
      GENERATED.has(item.name) ||
      item.name === "dist"
    )
      continue;
    const full = join(dir, item.name);
    const time = item.isDirectory()
      ? newestMtime(full)
      : lstatSync(full).mtimeMs;
    if (time > newest) newest = time;
  }
  return newest;
}

function managedRoots(root) {
  return [
    join(root, ".claude", "worktrees"),
    join(homedir(), "worktrees", "grenmet"),
  ];
}

// Why uncommitted or ignored data blocks removal, or null when only generated
// directories remain.
function dirtyReason(path) {
  const items = git(path, [
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--ignored=matching",
  ])
    .split("\0")
    .filter(Boolean);
  for (const item of items) {
    if (!item.startsWith("!! "))
      return "uncommitted or untracked files need preservation";
    const ignored = item.slice(3);
    const parts = ignored.split("/").filter(Boolean);
    if (parts.some((part) => CREDENTIAL_NAME.test(part)))
      return `credential-looking ignored file: ${ignored}`;
    // Build output and the hooks pnpm install generates are recreated by install.
    const generated =
      ignored.startsWith(".husky/_") ||
      parts.some((part) => GENERATED.has(part) || part === "dist");
    if (!generated) return `ignored data needs preservation: ${ignored}`;
  }
  return null;
}

/** Decide one worktree: { remove: true, branch } or { remove: false, reason }. */
export function judgeMerged(
  root,
  entry,
  {
    gh = defaultGh,
    repo = GRENMET_REPO,
    directories = (target) => processDirectories("/proc", { target }),
    minAgeMs = 0,
  } = {}
) {
  const keep = (reason) => ({ remove: false, reason });
  try {
    const main = realpathSync(root);
    const path = realpathSync(entry.path);
    if (path === main) return keep("main checkout is never removed");
    const branch = branchName(entry);
    if (!branch) return keep("detached HEAD, no branch to verify");
    if (PROTECTED_BRANCHES.has(branch))
      return keep(`${branch} is a shared branch`);
    if (entry.locked) return keep("worktree is locked");
    if (entry.prunable) return keep("registration needs repair first");
    const head = git(path, ["rev-parse", "HEAD"]).trim();
    if (head !== entry.head) return keep("revision changed during inspection");
    const merged = spawnSync(
      "git",
      ["merge-base", "--is-ancestor", head, BASE],
      { cwd: root, encoding: "utf8", timeout: 60_000 }
    );
    if (merged.status !== 0) return keep("branch tip is not in origin/dev");
    const pulls = pullsFor(gh, repo, branch);
    if (!pulls) return keep("could not read pull requests from GitHub");
    if (pulls.some((pull) => pull.state === "OPEN"))
      return keep("has an open pull request");
    // A new branch is trivially "merged"; require a merged PR for this tip.
    if (
      !pulls.some((pull) => pull.state === "MERGED" && pull.headRefOid === head)
    )
      return keep("no merged pull request for this branch tip");
    const dirty = dirtyReason(path);
    if (dirty) return keep(dirty);
    const stashes = git(root, ["stash", "list", "--format=%gs"]).split("\n");
    if (
      stashes.some(
        (line) =>
          line.includes(`On ${branch}:`) || line.includes(`on ${branch}:`)
      )
    )
      return keep("a stash references this branch");
    let cwds;
    try {
      cwds = directories(path);
    } catch {
      return keep("process not inspectable");
    }
    for (const cwd of cwds)
      if (cwd === path || inside(path, cwd))
        return keep("a running process is using this worktree");
    if (minAgeMs > 0 && Date.now() - newestMtime(path) < minAgeMs)
      return keep("recently active");
    return { remove: true, branch };
  } catch (error) {
    return keep(`could not verify safety (${error.message})`);
  }
}

/** Judge then remove one worktree and its branch. Returns one report line. */
export function cleanOne(root, entry, options = {}) {
  const verdict = judgeMerged(root, entry, options);
  const name = entry.path;
  if (!verdict.remove)
    return { removed: false, line: `kept ${name}: ${verdict.reason}` };
  if (options.apply === false)
    return {
      removed: false,
      line: `would remove ${name} and branch ${verdict.branch}`,
    };
  // Re-read and re-judge immediately before the normal Git removal.
  const latest = worktrees(root).find((item) => item.path === entry.path);
  const again = latest ? judgeMerged(root, latest, options) : null;
  if (
    !again?.remove ||
    latest.head !== entry.head ||
    latest.branch !== entry.branch
  )
    return { removed: false, line: `kept ${name}: changed during inspection` };
  try {
    git(root, ["worktree", "remove", "--", entry.path]);
  } catch {
    return {
      removed: false,
      line: `kept ${name}: git refused removal, not forced`,
    };
  }
  const branch = spawnSync("git", ["branch", "-d", "--", verdict.branch], {
    cwd: root,
    encoding: "utf8",
  });
  return {
    removed: true,
    line:
      branch.status === 0
        ? `removed ${name} and branch ${verdict.branch}`
        : `removed ${name}; kept branch ${verdict.branch} (git branch -d refused, not forced)`,
  };
}

function mainRoot(checkout) {
  return dirname(
    git(checkout, [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ]).trim()
  );
}

function refreshBase(root) {
  spawnSync("git", ["fetch", "-q", "origin", "dev"], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
  });
}

/** After `land --merge`: clean this PR's own worktree. Never throws. */
export function cleanupAfterMerge(number, options = {}) {
  const {
    gh = defaultGh,
    repo = GRENMET_REPO,
    checkout = process.cwd(),
  } = options;
  try {
    const root = mainRoot(checkout);
    const view = gh([
      "pr",
      "view",
      String(number),
      "--repo",
      repo,
      "--json",
      "headRefName",
    ]);
    const branch =
      view.status === 0 ? JSON.parse(view.stdout).headRefName : null;
    if (!branch) return "worktree cleanup: kept, could not read the PR branch";
    refreshBase(root);
    const entry = worktrees(root).find((item) => branchName(item) === branch);
    if (!entry)
      return `worktree cleanup: kept, no local worktree for ${branch}`;
    const roots = options.roots ?? managedRoots(root);
    if (!roots.some((dir) => inside(dir, resolve(entry.path))))
      return `worktree cleanup: kept, ${entry.path} is outside the managed worktree folders`;
    // Another agent may be working on the merged branch: same 2 h as the sweep.
    const cleanup = { minAgeMs: RECENT_MS, ...options, gh, repo };
    return `worktree cleanup: ${cleanOne(root, entry, cleanup).line}`;
  } catch (error) {
    return `worktree cleanup: kept, ${String(error.message).split("\n")[0]}`;
  }
}

/** The `--merged` sweep over every registered worktree. */
export function sweepMerged(checkout, log, options = {}) {
  const root = mainRoot(checkout);
  refreshBase(root);
  const roots = options.roots ?? managedRoots(root);
  for (const entry of worktrees(root))
    if (roots.some((dir) => inside(dir, resolve(entry.path))))
      log(cleanOne(root, entry, { minAgeMs: RECENT_MS, ...options }).line);
  if (options.apply === false) log("preview: pass --apply to remove");
}

export function run(
  argv,
  checkout = ROOT,
  log = console.log,
  directories = processDirectories,
  sweepGh = defaultGh
) {
  const { values } = parseArgs({
    args: argv,
    options: {
      remove: { type: "string" },
      root: { type: "string" },
      merged: { type: "boolean" },
      apply: { type: "boolean" },
      repo: { type: "string" },
    },
  });
  if (values.merged) {
    sweepMerged(checkout, log, {
      apply: Boolean(values.apply),
      gh: sweepGh,
      roots:
        values.root === undefined
          ? undefined
          : [manualRoot(mainRoot(checkout), values.root)],
      repo: values.repo ?? GRENMET_REPO,
    });
    return 0;
  }
  const common = git(checkout, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]).trim();
  const root = dirname(common);
  if (!worktrees(root).some((entry) => resolve(entry.path) === root))
    throw new Error("Cannot establish the canonical main checkout");
  // An empty --root must fail, not silently fall back to the default scope.
  const options =
    values.root === undefined ? {} : { allowed: manualRoot(root, values.root) };
  if (values.remove)
    log(
      JSON.stringify(
        removeWorktree(root, values.remove, directories, options),
        null,
        2
      )
    );
  else {
    const allowed = options.allowed ?? join(root, ".claude", "worktrees");
    const plan = worktrees(root)
      .filter((entry) => inside(allowed, resolve(entry.path)))
      .map((entry) => inspectWorktree(root, entry, directories, options));
    log(
      JSON.stringify(
        {
          mode: "preview",
          root: allowed,
          base: git(root, ["rev-parse", BASE]).trim(),
          worktrees: plan,
        },
        null,
        2
      )
    );
  }
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
