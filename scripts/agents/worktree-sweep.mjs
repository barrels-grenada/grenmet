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
// Known generated directories that may be removed with their worktree.
const GENERATED = new Set([
  "node_modules",
  ".next",
  ".turbo",
  "dist",
  "coverage",
]);
const STATUS_PATH = 3;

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

/** Status lines that are not only known generated directories. */
export function blockingFiles(porcelain) {
  return porcelain
    .split("\n")
    .filter(Boolean)
    .filter((line) => {
      const path = line.slice(STATUS_PATH).replace(/^"|"$/gu, "");
      const parts = path.split("/");
      // Anything under a `private` folder blocks removal, even inside dist or
      // coverage: the repo's private data lives in /private/ and is never discarded.
      if (parts.includes("private")) return true;
      return !parts.some((part) => GENERATED.has(part));
    });
}

const SHOWN = 5;

/** Decide one worktree: { remove: true } or { remove: false, why }. */
export function judge(git, repoDir, dir) {
  const head = git(dir, ["rev-parse", "HEAD"]);
  if (head.status !== 0)
    return { remove: false, why: "not a readable worktree" };
  const common = git(dir, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  const mine = git(repoDir, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  if (common.status !== 0 || mine.status !== 0 || common.stdout !== mine.stdout)
    return { remove: false, why: "gitdir does not belong to this repository" };
  const dirty = git(dir, [
    "status",
    "--porcelain",
    "--ignored",
    "--untracked-files=all",
  ]);
  if (dirty.status !== 0) return { remove: false, why: "status unreadable" };
  const files = blockingFiles(dirty.stdout);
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
  const tip = git(repoDir, ["rev-parse", "origin/dev"]);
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
function sweepEntry(entry, { args, git, out, realMain }) {
  const dir = join(args.root, entry.name);
  if (realpathSync(dir) === realMain) {
    out(`keep ${entry.name}: main checkout`);
    return 0;
  }
  if (!existsSync(join(dir, ".git"))) {
    out(`keep ${entry.name}: not a git worktree`);
    return 0;
  }
  const verdict = judge(git, args.repoDir, dir);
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
  } = {}
) {
  const args = parseArgs(argv);
  const roots = checkRoots(args, base, out);
  if (roots.code !== undefined) return roots.code;
  git(args.repoDir, ["fetch", "-q", "origin", "dev"]);
  let failed = 0;
  for (const entry of list(args.root)) {
    if (!entry.isDirectory() || SKIP.has(entry.name)) continue;
    failed += sweepEntry(entry, { args, git, out, realMain: roots.realMain });
  }
  if (!args.apply) out("dry run: pass --apply to remove");
  return failed > 0 ? 1 : 0;
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
)
  process.exit(run(process.argv.slice(2)));
