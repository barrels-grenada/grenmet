#!/usr/bin/env node
// Quarantine task worktrees whose HEAD is merged into origin/dev, which have no
// tracked changes and are idle (worktree-quarantine.mjs: moved aside, restorable
// for the retention window). Dry run unless --apply. Never forces; prints what
// it kept and why.
//
// Usage: node scripts/agents/worktree-sweep.mjs [--apply] [--root <dir>]
//          [--repo-dir <main checkout>] [--quarantine-root <dir>] [--idle-hours 2]
// Defaults: root ~/worktrees/grenmet, repo-dir ~/grenmet.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { basename, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { makeGate } from "./worktree-activity.mjs";
import {
  defaultQuarantineRoot,
  HEAVY,
  quarantineWorktree,
} from "./worktree-quarantine.mjs";

const SKIP = new Set(["claude-managed"]);
// Heavy dependency and cache folders (HEAVY, in worktree-quarantine.mjs): git
// reports them as one directory entry and they are never descended into. Their
// content is installed or rebuilt from lockfiles and registries, so it is not
// ours: that is also why a `.env` or key-like file inside one (a package's own
// fixture) does not block. They are deleted from the quarantined copy.
// Small generated folders: removable, but git collapses them to one entry, so they
// are walked (bounded) for a private or secret-like file before they count as clean.
const SMALL_GENERATED = new Set(["dist", "coverage", "build"]);
const GENERATED = new Set([...HEAVY, ...SMALL_GENERATED]);
// packages/api-client/dist alone holds more than 21,000 files.
const WALK_CAP = 60_000;
const PROGRESS_EVERY = 25;
const STATUS_PATH = 3;
const SECRET_NAME =
  /^\.env|credential|secret|token|adminsdk|private[-_]?key|service[-_]?account.*\.json$|\.(pem|key|p8|p12|pfx|jks|keystore)$|^id_[a-z0-9_]+(\.pub)?$|^\.(netrc|npmrc)$/iu;
// A file inside dist, coverage or build (loose and listed by git, or found by
// walking an ignored folder) passes only when it looks like build output.
// Anything else, such as a stray `.log` or `.csv`, blocks. `.json` and `.html`
// are not build output by name (a `token.json` or an exported `report.html`
// looks the same): they pass only inside a folder that a workspace package
// declares as its output (see knownOutput).
const BUILD_OUTPUT =
  /\.(js|mjs|cjs|map|css|svg|png|jpe?g|woff2?|ico|tsbuildinfo|info)$|\.d\.ts$/iu;
const STRUCTURED_OUTPUT = /\.(json|html)$/iu;
// Tool caches: rebuilt by the tool on its next run, so they pass like HEAVY.
const TOOL_CACHE = new Set([
  ".mypy_cache",
  ".pytest_cache",
  ".ruff_cache",
  ".hypothesis",
  ".content-collections",
]);
// Single files a build or the code generator writes, ignored by git.
const GENERATED_FILES = new Set([
  "tsconfig.tsbuildinfo",
  "next-env.d.ts",
  "kubb-lock.json",
]);
const PYCACHE = "__pycache__";
const COMPILED_PYTHON = /\.py[co]$/u;
// `husky` writes this folder on every install.
const HUSKY_GENERATED = ".husky/_/";
// Names that are never cache content, not even in the type checker's cache.
const PRIVATE_IN_CACHE =
  /^(private|\.env.*|id_[a-z0-9_]+(\.pub)?|\.netrc|\.npmrc)$|\.(pem|key|p8|p12|pfx|jks|keystore)$/iu;
// The type checker names its cache after Python modules such as `secrets` and
// `google.auth.credentials`: folders, and files that end like this. Nothing else
// with a secret-like name, or below such a folder, is a cache file.
const MYPY_CACHE = ".mypy_cache";
const MODULE = /^\w+$/u;
const MYPY_FILE = /^\w+\.(meta|data)\.(json|ff)$/u;
// What our builds write for one source file, and the extensions it may have.
const COMPILED = /(\.d\.ts|\.js)(\.map)?$/u;
const SOURCE_EXTENSIONS = [".ts", ".tsx"];
const OUT_DIR = /"outDir"\s*:\s*"([^"]+)"/u;
const PACKAGE_ENTRY_FIELDS = ["main", "module", "types", "typings"];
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
    quarantineRoot: defaultQuarantineRoot(),
    idleHours: 2,
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--apply") out.apply = true;
    else if (argv[i] === "--quarantine-root") out.quarantineRoot = argv[++i];
    else if (argv[i] === "--idle-hours") out.idleHours = Number(argv[++i]);
    else if (argv[i] === "--root") out.root = argv[++i];
    else if (argv[i] === "--repo-dir") out.repoDir = argv[++i];
    else return { error: `unknown argument ${argv[i]}` };
  }
  if (!(out.root && out.repoDir && out.quarantineRoot))
    return {
      error:
        "usage: worktree-sweep.mjs [--apply] [--root d] [--repo-dir d] [--quarantine-root d] [--idle-hours n]",
    };
  if (!(out.idleHours >= 0)) return { error: "--idle-hours needs a number" };
  return out;
}

/** True when a package declares `folderRel` (dist/build) as its build output. */
export function knownOutput(
  dir,
  folderRel,
  read = readFileSync,
  list = readdirSync
) {
  if (!dir) return false;
  const folder = basename(folderRel);
  const pkgRel = folderRel.includes("/")
    ? folderRel.slice(0, folderRel.lastIndexOf("/"))
    : "";
  const pkgDir = join(dir, pkgRel);
  if (folder === "coverage") {
    // Content, not just the name: the folder holds a coverage tool's report.
    return ["lcov.info", "coverage-final.json", "lcov-report"].some((f) =>
      existsSync(join(dir, folderRel, f))
    );
  }
  const declared = [];
  try {
    const pkg = JSON.parse(read(join(pkgDir, "package.json"), "utf8"));
    for (const field of PACKAGE_ENTRY_FIELDS)
      if (typeof pkg[field] === "string") declared.push(pkg[field]);
  } catch {
    return false; // not a workspace package: nothing declares this folder
  }
  try {
    for (const name of list(pkgDir).filter(
      (n) => n.startsWith("tsconfig") && n.endsWith(".json")
    )) {
      const found = OUT_DIR.exec(read(join(pkgDir, name), "utf8"));
      if (found) declared.push(found[1]);
    }
  } catch {
    // no readable tsconfig: package.json fields alone decide
  }
  return declared.some((path) => normalize(path).split(sep)[0] === folder);
}

/** Why one file or folder name inside a generated folder blocks, or null. */
function nameBlocks(name, structuredOk) {
  if (name === "private" || SECRET_NAME.test(name)) return true;
  if (BUILD_OUTPUT.test(name)) return false;
  return !(structuredOk && STRUCTURED_OUTPUT.test(name));
}

/**
 * True for a compiled file in a declared dist folder whose source is still in
 * the package's src folder. A generated name such as `tokenSchema.js` looks like
 * a secret, but it is only the build of `src/.../tokenSchema.ts`.
 */
function compiledFromSource(root, path, exists = existsSync) {
  const parts = path.split("/");
  const at = parts.indexOf("dist");
  if (at < 0 || !COMPILED.test(path)) return false;
  const source = [...parts.slice(0, at), "src", ...parts.slice(at + 1)]
    .join("/")
    .replace(COMPILED, "");
  return SOURCE_EXTENSIONS.some((ext) => exists(join(root, source + ext)));
}

/**
 * The tool cache or hook folder a path is in: its name, the folders before it and
 * what follows it. A plain file that only has the name of one is not a cache:
 * then `name` is null and `before` holds all folders of the path.
 */
function cacheOf(parts, isFolder) {
  const folders = isFolder ? parts : parts.slice(0, -1);
  if (`${folders.join("/")}/`.startsWith(HUSKY_GENERATED))
    return { name: HUSKY_GENERATED, before: [], rest: parts.slice(2) };
  const at = folders.findIndex((part) => TOOL_CACHE.has(part));
  return at < 0
    ? { name: null, before: folders, rest: [] }
    : {
        name: parts[at],
        before: parts.slice(0, at),
        rest: parts.slice(at + 1),
      };
}

/**
 * True when a folder below dist, coverage or build has a secret-like name. The
 * walk of a wholly ignored output folder blocks it too.
 */
function secretFolderInOutput(folders) {
  if (folders.some((part) => HEAVY.has(part))) return false;
  const at = folders.findIndex((part) => SMALL_GENERATED.has(part));
  return (
    at >= 0 && folders.slice(at + 1).some((part) => SECRET_NAME.test(part))
  );
}

/**
 * True when a path inside a tool cache or hook folder may hold a secret: any
 * folder or file on it has a secret-like name. Only the type checker names
 * things after modules, so in its cache such a path passes when its folders can
 * be modules and its file is one the type checker writes.
 */
function blocksInCache(rest, isFolder, cache) {
  if (rest.some((name) => PRIVATE_IN_CACHE.test(name))) return true;
  if (!rest.some((name) => SECRET_NAME.test(name))) return false;
  if (cache !== MYPY_CACHE) return true;
  const folders = isFolder ? rest : rest.slice(0, -1);
  if (folders.some((name) => SECRET_NAME.test(name) && !MODULE.test(name)))
    return true;
  return !(isFolder || MYPY_FILE.test(rest.at(-1)));
}

/**
 * Private or secret-like names anywhere inside a tool cache or hook folder. One
 * that is too large to inspect blocks, like a generated folder.
 */
export function scanCache(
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
    seen += entries.length;
    if (seen > cap) return [...found, `${current} (too many files)`];
    for (const entry of entries) {
      const path = `${current}/${entry.name}`;
      const isFolder = entry.isDirectory();
      const { name: cache, rest } = cacheOf(path.split("/"), isFolder);
      if (blocksInCache(rest, isFolder, cache)) found.push(path);
      else if (isFolder) stack.push(path);
    }
  }
  return found;
}

/**
 * Files inside an ignored __pycache__ that are not compiled Python. One with a
 * secret-like name passes only while its source is still beside the folder.
 */
function scanPycache(root, rel, list = readdirSync) {
  const compiled = ({ name }) =>
    COMPILED_PYTHON.test(name) &&
    (!SECRET_NAME.test(name) ||
      existsSync(join(root, rel, "..", `${name.split(".")[0]}.py`)));
  try {
    return list(join(root, rel), { withFileTypes: true })
      .filter((e) => !(e.isFile() && compiled(e)))
      .map((e) => `${rel}/${e.name}`);
  } catch {
    return [`${rel} (unreadable)`];
  }
}

/**
 * Walk one generated folder (not following symlinks, skipping heavy folders)
 * and return the relative paths that must block removal: a `private` or
 * secret-like name, a file that is not build output, or a folder too large to
 * inspect. Folders are descended; only files are judged by extension.
 */
export function scanGenerated(
  root,
  rel,
  { list = readdirSync, cap = WALK_CAP, structuredOk = false } = {}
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
    seen += entries.length;
    if (seen > cap) return [...found, `${current} (too many files)`];
    for (const entry of entries) {
      const path = `${current}/${entry.name}`;
      const verdict = entryVerdict(entry, structuredOk);
      if (verdict === "descend") stack.push(path);
      if (verdict !== "block") continue;
      if (!(structuredOk && entry.isFile() && compiledFromSource(root, path)))
        found.push(path);
    }
  }
  return found;
}

/** "block", "descend" (a folder to walk) or "pass" for one walked entry. */
function entryVerdict(entry, structuredOk) {
  if (entry.name === "private" || SECRET_NAME.test(entry.name)) return "block";
  if (entry.isDirectory()) return HEAVY.has(entry.name) ? "pass" : "descend";
  return nameBlocks(entry.name, structuredOk) ? "block" : "pass";
}

/** The same for an ignored entry in a dist, coverage or build folder. */
function outputBlocks(line, { path, parts, isFolder, dir, scan }) {
  const at = parts.findIndex((part) => SMALL_GENERATED.has(part));
  const structuredOk = knownOutput(dir, parts.slice(0, at + 1).join("/"));
  if (!isFolder)
    return nameBlocks(parts.at(-1) ?? "", structuredOk) &&
      !(structuredOk && compiledFromSource(dir, path))
      ? [line]
      : [];
  if (!dir) return [];
  return scan(dir, parts.join("/"), { structuredOk }).map(
    (hit) => `${line.slice(0, STATUS_PATH)}${hit}`
  );
}

/** The status lines of one `git status` entry that block removal (maybe none). */
function lineBlocks(line, dir, scan) {
  const path = line.slice(STATUS_PATH).replace(QUOTES, "");
  const parts = path.split("/").filter(Boolean);
  // Anything under a `private` folder blocks removal, even inside dist or
  // coverage: the repo's private data lives in /private/ and is never discarded.
  if (parts.includes("private")) return [line];
  // Only an ignored entry (`!!`) may be passed as generated. Untracked, modified,
  // staged, renamed or deleted entries are work, even under node_modules or dist.
  if (!line.startsWith("!!")) return [line];
  const isFolder = TRAILING_SLASH.test(path);
  const scanned = (scanFolder) =>
    isFolder && dir
      ? scanFolder(dir, parts.join("/")).map(
          (hit) => `${line.slice(0, STATUS_PATH)}${hit}`
        )
      : [];
  const { name: cache, before, rest } = cacheOf(parts, isFolder);
  // Before the rules that pass something: none of them may hide such a folder.
  if (secretFolderInOutput(before)) return [line];
  if (cache) {
    const blocked =
      parts.some((part) => PRIVATE_IN_CACHE.test(part)) ||
      blocksInCache(rest, isFolder, cache);
    return blocked ? [line] : scanned(scanCache);
  }
  if (!isFolder && GENERATED_FILES.has(parts.at(-1))) return [];
  if (isFolder && parts.at(-1) === PYCACHE) return scanned(scanPycache);
  if (!parts.some((part) => GENERATED.has(part))) return [line];
  if (parts.some((part) => HEAVY.has(part))) return [];
  return outputBlocks(line, { path, parts, isFolder, dir, scan });
}

/**
 * Status lines that are not only known generated directories. Pass `dir` (the
 * worktree) so generated folders git collapsed into one entry are walked, and
 * so a package's declared output folder is recognised.
 */
export function blockingFiles(porcelain, dir = null, scan = scanGenerated) {
  return porcelain
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => lineBlocks(line, dir, scan));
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
  return {
    remove: true,
    checks: [
      "same repository",
      "own commits",
      "HEAD merged into origin/dev",
      gate ? "idle" : "idle gate not set",
      "git status: only known generated folders, none holding a private or secret-like file",
    ],
  };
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
function sweepEntry(
  entry,
  { args, git, out, realMain, gate, ctx, quarantine }
) {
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
  const moved = quarantine({
    dir,
    name: entry.name,
    repoDir: args.repoDir,
    root: args.quarantineRoot,
    git,
    host: hostname() || "factory",
    checks: verdict.checks,
  });
  if (moved.ok) {
    out(`quarantined ${entry.name}: ${moved.dest} (restore with --restore)`);
    return 0;
  }
  out(`keep ${entry.name}: ${moved.why}`);
  return moved.keep ? 0 : 1;
}

export function run(
  argv,
  {
    base = join(homedir(), "worktrees", "grenmet"),
    git = defaultGit,
    out = (l) => console.log(l),
    list = (d) => readdirSync(d, { withFileTypes: true }),
    gate,
    quarantine = quarantineWorktree,
  } = {}
) {
  const args = parseArgs(argv);
  const roots = checkRoots(args, base, out);
  if (roots.code !== undefined) return roots.code;
  if (args.apply && !gate) {
    console.error(
      "refusing --apply without the idle gate: run it through factory-health.mjs, or the sweep CLI, which sets it"
    );
    return 2;
  }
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
        quarantine,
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
  process.exit(
    run(process.argv.slice(2), {
      gate: makeGate({
        idleHours: parseArgs(process.argv.slice(2)).idleHours ?? 2,
      }),
    })
  );
