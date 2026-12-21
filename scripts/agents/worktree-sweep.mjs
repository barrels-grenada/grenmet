#!/usr/bin/env node
// Remove task worktrees whose HEAD is merged into origin/dev and which have no
// tracked changes. Dry run unless --apply. Never forces a removal; prints what
// it kept and why.
//
// Usage: node scripts/agents/worktree-sweep.mjs [--apply] [--root <dir>]
//          [--repo-dir <main checkout>]
// Defaults: root ~/worktrees/grenmet, repo-dir ~/grenmet.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SKIP = new Set(["claude-managed"]);
// Heavy dependency and cache folders: reported by git as one directory entry and
// never descended into. Their content is installed or rebuilt from lockfiles and
// registries, so it is not ours: that is also why a `.env` or key-like file inside
// one (a package's own fixture) does not block removal. Only a `private` folder
// name still blocks, and only if git shows it, which it does not inside these.
const HEAVY = new Set([
  "node_modules",
  ".next",
  ".turbo",
  ".venv",
  ".pnpm-store",
  "ms-playwright",
]);
// Small generated folders: removable, but git collapses them to one entry, so they
// are walked (bounded) for a private or secret-like file before they count as clean.
const SMALL_GENERATED = new Set(["dist", "coverage", "build"]);
const GENERATED = new Set([...HEAVY, ...SMALL_GENERATED]);
const WALK_CAP = 20_000;
const PROGRESS_EVERY = 25;
const STATUS_PATH = 3;
const SECRET_NAME =
  /^\.env|credential|secret|service[-_]?account.*\.json$|\.(pem|key|p8|p12|pfx|jks|keystore)$|^id_[a-z0-9_]+(\.pub)?$|^\.(netrc|npmrc)$/iu;
// A loose ignored file directly reported under dist, coverage or build (git shows
// the file, not the folder, when the folder also holds tracked files) passes only
// when it looks like build output. Anything else, such as a stray `.log`, blocks.
const GENERATED_FILE =
  /\.(js|mjs|cjs|map|css|html|json|svg|png|jpe?g|woff2?|ico|tsbuildinfo|info)$|\.d\.ts$/iu;
const TRAILING_SLASH = /\/$/u;
const QUOTES = /^"|"$/gu;

export function defaultGit(cwd, args) {
  const done = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  return { status: done.status ?? 1, stdout: (done.stdout ?? "").trim() };
}

export function parseArgs(argv) {
  const out = {
    apply: false,
    repoDir: join(homedir(), "grenmet"),
    root: join(homedir(), "worktrees", "grenmet"),
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--apply") out.apply = true;
    else if (argv[i] === "--root") out.root = argv[++i];
    else if (argv[i] === "--repo-dir") out.repoDir = argv[++i];
    else return { error: `unknown argument ${argv[i]}` };
  }
  if (!(out.root && out.repoDir))
    return {
      error: "usage: worktree-sweep.mjs [--apply] [--root d] [--repo-dir d]",
    };
  return out;
}

/**
 * Walk one small generated folder (not following symlinks, skipping heavy
 * folders) and return the relative paths that must block removal: a `private`
 * name, a secret-like name, or a folder too large to inspect.
 */
export function scanGenerated(
  root,
  rel,
  { list = readdirSync, cap = WALK_CAP } = {}
) {
  const found = [];
  const stack = [rel];
  let seen = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = list(join(root, current), { withFileTypes: true });
    } catch {
      found.push(`${current} (unreadable)`);
      continue;
    }
    for (const entry of entries) {
      const path = `${current}/${entry.name}`;
      seen += 1;
      if (seen > cap) return [...found, `${current} (too many files)`];
      if (entry.name === "private" || SECRET_NAME.test(entry.name))
        found.push(path);
      else if (entry.isDirectory() && !HEAVY.has(entry.name)) stack.push(path);
    }
  }
  return found;
}

/**
 * Status lines that are not only known generated directories. Pass `dir` (the
 * worktree) so small generated folders git collapsed into one entry are walked.
 */
export function blockingFiles(porcelain, dir = null, scan = scanGenerated) {
  const blocking = [];
  for (const line of porcelain.split("\n").filter(Boolean)) {
    const path = line.slice(STATUS_PATH).replace(QUOTES, "");
    const parts = path.split("/").filter(Boolean);
    // Anything under a `private` folder blocks removal, even inside dist or
    // coverage: the repo's private data lives in /private/ and is never discarded.
    if (parts.includes("private")) blocking.push(line);
    else if (!parts.some((part) => GENERATED.has(part))) blocking.push(line);
    else if (parts.some((part) => HEAVY.has(part))) continue;
    else if (SECRET_NAME.test(parts.at(-1) ?? "")) blocking.push(line);
    else if (!(TRAILING_SLASH.test(path) || GENERATED_FILE.test(path)))
      blocking.push(line);
    else if (dir && TRAILING_SLASH.test(path)) {
      for (const hit of scan(dir, parts.join("/")))
        blocking.push(`${line.slice(0, STATUS_PATH)}${hit}`);
    }
  }
  return blocking;
}

const SHOWN = 5;

/**
 * Decide one worktree: { remove: true } or { remove: false, why }.
 * Cheap checks first (HEAD, repository, own commits, merged); then `gate` (the
 * caller's idle check); `git status` last, so it runs only for real candidates.
 * `ctx` may carry { mainCommon, tip } resolved once per run.
 */
export function judge(git, repoDir, dir, { gate, ctx = {} } = {}) {
  const head = git(dir, ["rev-parse", "HEAD"]);
  if (head.status !== 0)
    return { remove: false, why: "not a readable worktree" };
  const common = git(dir, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  const mine =
    ctx.mainCommon ??
    git(repoDir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (common.status !== 0 || mine.status !== 0 || common.stdout !== mine.stdout)
    return { remove: false, why: "gitdir does not belong to this repository" };
  const tip = ctx.tip ?? git(repoDir, ["rev-parse", "origin/dev"]);
  if (tip.status !== 0) return { remove: false, why: "origin/dev unreadable" };
  const created = git(dir, ["reflog", "show", "--format=%H", "HEAD"]);
  const first = created.stdout.split("\n").filter(Boolean).pop();
  if (created.status !== 0 || !first)
    return {
      remove: false,
      why: "no creation record to prove the branch has own commits",
    };
  if (head.stdout === first || head.stdout === tip.stdout)
    return {
      remove: false,
      why: "no commits of its own yet (new or unused worktree)",
    };
  const merged = git(repoDir, [
    "merge-base",
    "--is-ancestor",
    head.stdout,
    "origin/dev",
  ]);
  if (merged.status !== 0)
    return { remove: false, why: "HEAD not merged into origin/dev" };
  const busy = gate?.(dir);
  if (busy) return { remove: false, why: `active (${busy})` };
  // `=matching` reports an ignored folder as one entry instead of listing every
  // file inside it (node_modules alone can be 100,000 files).
  const dirty = git(dir, [
    "status",
    "--porcelain",
    "--ignored=matching",
    "--untracked-files=all",
  ]);
  if (dirty.status !== 0) return { remove: false, why: "status unreadable" };
  const files = blockingFiles(dirty.stdout, dir);
  if (files.length > 0) {
    const shown = files
      .slice(0, SHOWN)
      .map((l) => l.trim())
      .join(", ");
    const more =
      files.length > SHOWN ? ` and ${files.length - SHOWN} more` : "";
    return {
      remove: false,
      why: `has changed, untracked or ignored files: ${shown}${more}`,
    };
  }
  return { remove: true };
}

// Checks the roots before sweeping. Returns { code } to stop with, or { realMain }.
function checkRoots(args, base, out) {
  if (args.error) {
    console.error(args.error);
    return { code: 2 };
  }
  if (!existsSync(args.root)) {
    out(`no worktree root at ${args.root}`);
    return { code: 0 };
  }
  if (!existsSync(args.repoDir)) {
    console.error(`no main checkout at ${args.repoDir}`);
    return { code: 2 };
  }
  const realBase = realpathSync(base);
  const realRoot = realpathSync(args.root);
  if (realRoot !== realBase && !realRoot.startsWith(realBase + sep)) {
    console.error(`refusing --root ${args.root}: not under ${base}`);
    return { code: 2 };
  }
  return { realMain: realpathSync(args.repoDir) };
}

// Sweeps one worktree folder; returns 1 when git refused to remove it, else 0.
function sweepEntry(entry, { args, git, out, realMain, gate, ctx }) {
  const dir = join(args.root, entry.name);
  if (realpathSync(dir) === realMain) {
    out(`keep ${entry.name}: main checkout`);
    return 0;
  }
  if (!existsSync(join(dir, ".git"))) {
    out(`keep ${entry.name}: not a git worktree`);
    return 0;
  }
  const verdict = judge(git, args.repoDir, dir, { gate, ctx });
  if (!verdict.remove) {
    out(`keep ${entry.name}: ${verdict.why}`);
    return 0;
  }
  if (!args.apply) {
    out(
      `would remove ${entry.name}: merged into origin/dev, no tracked changes`
    );
    return 0;
  }
  // The run-level /proc read can be a minute old: look again at this one worktree
  // right before removing it, and leave it if a session started meanwhile.
  const busy = gate?.(dir, { fresh: true });
  if (busy) {
    out(`keep ${entry.name}: active (${busy})`);
    return 0;
  }
  const done = git(args.repoDir, ["worktree", "remove", dir]);
  if (done.status === 0) {
    out(`removed ${entry.name}`);
    return 0;
  }
  out(
    `keep ${entry.name}: git refused removal (untracked or locked files); not forced`
  );
  return 1;
}

export function run(
  argv,
  {
    base = join(homedir(), "worktrees", "grenmet"),
    git = defaultGit,
    out = (l) => console.log(l),
    list = (d) => readdirSync(d, { withFileTypes: true }),
    gate,
  } = {}
) {
  const args = parseArgs(argv);
  const roots = checkRoots(args, base, out);
  if (roots.code !== undefined) return roots.code;
  git(args.repoDir, ["fetch", "-q", "origin", "dev"]);
  const ctx = {
    mainCommon: git(args.repoDir, [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ]),
    tip: git(args.repoDir, ["rev-parse", "origin/dev"]),
  };
  const entries = list(args.root).filter((e) => !SKIP.has(e.name));
  let failed = 0;
  let done = 0;
  for (const entry of entries) {
    if (entry.isSymbolicLink?.()) out(`keep ${entry.name}: symlink`);
    else if (entry.isDirectory())
      failed += sweepEntry(entry, {
        args,
        git,
        out,
        realMain: roots.realMain,
        gate,
        ctx,
      });
    done += 1;
    if (done % PROGRESS_EVERY === 0)
      out(`progress: ${done} of ${entries.length} worktrees checked`);
  }
  if (!args.apply) out("dry run: pass --apply to remove");
  return failed > 0 ? 1 : 0;
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
)
  process.exit(run(process.argv.slice(2)));
