#!/usr/bin/env node
// One command to set up a task worktree: `pnpm new:worktree <topic>`.
//
// Creates ~/worktrees/<repo>/<topic> on a new branch from a freshly fetched
// origin/dev, makes sure `.agents/skills` is the symlink to `.claude/skills`,
// installs the Husky wrappers (a worktree made with plain `git worktree add`
// has no `.husky/_`, so commit-msg and pre-push never ran: #2976, #3036), and
// with --install runs the dependency steps through the heavy wrapper.
//
// Usage: node scripts/agents/new-worktree.mjs <topic> [--branch <name>]
//          [--base origin/dev] [--install] [--api] [--dry-run]
//   --install  pnpm install --frozen-lockfile, then build @barrelsgd/api-client
//   --api      uv sync --frozen --package fast-back --package gms-ingest
//   --dry-run  print the steps and run nothing
// Exit codes: 0 done, 1 a step failed, 2 bad arguments.

import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const EXIT_FAIL = 1;
const EXIT_USAGE = 2;
const TOPIC = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,100}$/u;
// origin/ then a branch name that starts alphanumeric (never a dash).
const BASE = /^origin\/[A-Za-z0-9][A-Za-z0-9._/-]{0,100}$/u;
const HEAVY = join(homedir(), ".local", "bin", "heavy");

function readFlags(argv) {
  const options = {
    api: false,
    base: "origin/dev",
    branch: null,
    dryRun: false,
    help: false,
    install: false,
    topic: null,
  };
  const flags = {
    "--api": "api",
    "--dry-run": "dryRun",
    "--install": "install",
  };
  const args = [...argv];
  while (args.length > 0) {
    const arg = args.shift();
    if (arg === "--help" || arg === "-h") options.help = true;
    else if (flags[arg]) options[flags[arg]] = true;
    else if (arg === "--branch" || arg === "--base") {
      const value = args.shift();
      if (value === undefined || value.startsWith("-"))
        return { error: " needs a value" };
      options[arg.slice(2)] = value;
    } else if (arg.startsWith("-")) return { error: "unknown option " };
    else if (options.topic === null) options.topic = arg;
    else return { error: "unexpected argument " };
  }
  return { options };
}

function checkNames(options) {
  if (options.topic === null)
    return "a topic is required, for example 3313-review-gate";
  if (!TOPIC.test(options.topic) || options.topic.includes(".."))
    return `topic "${options.topic}" must be letters, digits, dot, dash or underscore (no slashes)`;
  if (
    !BRANCH.test(options.branch) ||
    options.branch.includes("..") ||
    options.branch.endsWith("/") ||
    options.branch.endsWith(".lock")
  )
    return `branch "${options.branch}" is not a safe branch name`;
  if (!BASE.test(options.base) || options.base.includes(".."))
    return `base "${options.base}" must be an origin/* ref (a local branch is not trusted)`;
  return null;
}

/** Parse argv. Returns { options } or { error }. */
export function parseArgs(argv) {
  const read = readFlags(argv);
  if (read.error || read.options.help) return read;
  const { options } = read;
  options.branch ??= options.topic === null ? "" : `task/${options.topic}`;
  const error = checkNames(options);
  return error ? { error } : { options };
}

/** The main checkout root: the parent of the shared git directory. */
export function mainRootFrom(commonDir, cwd) {
  return dirname(resolve(cwd, commonDir));
}

/** ~/worktrees/<repo>/<topic>, <repo> being the main checkout's folder name. */
export function worktreePath({ home, mainRoot, topic }) {
  return join(home, "worktrees", basename(mainRoot), topic);
}

/** The ordered steps for the options; each is { label, cmd, args, cwd }. */
export function buildPlan({ home, mainRoot, options }) {
  const path = worktreePath({ home, mainRoot, topic: options.topic });
  const [remote, ...rest] = options.base.split("/");
  const steps = [
    {
      args: [
        "-C",
        mainRoot,
        "fetch",
        "-q",
        "--end-of-options",
        remote,
        rest.join("/"),
      ],
      cmd: "git",
      label: `fetch ${options.base}`,
    },
    {
      args: [
        "-C",
        mainRoot,
        "worktree",
        "add",
        "--no-track",
        "-b",
        options.branch,
        path,
        // The full ref name: a tag or local branch called origin/dev cannot win.
        `refs/remotes/${options.base}`,
      ],
      cmd: "git",
      label: `create ${path} on ${options.branch}`,
    },
  ];
  const heavy = (label, cmd, args) => ({
    args: [cmd, ...args],
    cmd: HEAVY,
    cwd: path,
    label,
  });
  if (options.install) {
    steps.push(
      heavy("install dependencies", "pnpm", ["install", "--frozen-lockfile"]),
      heavy("build the api-client", "pnpm", [
        "turbo",
        "run",
        "build",
        "--filter=@barrelsgd/api-client",
      ])
    );
  }
  if (options.api) {
    steps.push(
      heavy("sync the API environment", "uv", [
        "sync",
        "--frozen",
        "--package",
        "fast-back",
        "--package",
        "gms-ingest",
      ])
    );
  }
  return { path, steps };
}

/**
 * Husky binary to use: the main checkout's only. The worktree's tree comes from
 * the base ref, so a tracked node_modules/.bin/husky there is not trusted (#3338).
 */
export function huskyBin({ exists, mainRoot }) {
  const bin = join(mainRoot, "node_modules", ".bin", "husky");
  return exists(bin) ? bin : null;
}

/**
 * Husky 9 rewrites core.hooksPath in the shared .git/config to the relative
 * `.husky/_`. When it was absolute before, put the absolute value back (#3338).
 * `git` runs git with the given arguments in the main checkout and returns its
 * trimmed stdout ("" when the key is unset or the call fails).
 */
export function restoreHooksPath({ before, git }) {
  if (!(before && isAbsolute(before))) return false;
  if (git(["config", "--get", "core.hooksPath"]) === before) return false;
  git(["config", "core.hooksPath", before]);
  return true;
}

/** Make `.agents/skills` the symlink to `../.claude/skills`. True if changed. */
export function ensureSkillsLink(path) {
  // A symlinked .agents that points outside the worktree would make the rmSync
  // below delete files elsewhere: refuse it (#3338).
  const agents = join(path, ".agents");
  const inside = realpathSync(path) + sep;
  if (!(realpathSync(agents) + sep).startsWith(inside))
    throw new Error(
      `${agents} points outside the worktree; refusing to touch it`
    );
  const link = join(agents, "skills");
  let isLink = false;
  try {
    isLink = lstatSync(link).isSymbolicLink();
  } catch {
    isLink = false;
  }
  if (isLink) return false;
  rmSync(link, { force: true, recursive: true });
  symlinkSync("../.claude/skills", link);
  return true;
}

export function guidance(path, options) {
  return [
    `Worktree ready: ${path} (branch ${options.branch})`,
    `  cd ${path}`,
    options.install
      ? "  dependencies installed; the api-client dist is built"
      : "  dependencies not installed: rerun with --install, or run it through heavy: ~/.local/bin/heavy pnpm install --frozen-lockfile",
    "  API tests: run them from this worktree root with scripts/agents/api-env.sh (never the main checkout's copy)",
    "  Hooks: .husky/_ is installed here, so commit-msg and pre-push will run",
  ];
}

function exec(step) {
  return spawnSync(step.cmd, step.args, {
    cwd: step.cwd,
    stdio: "inherit",
  }).status;
}

function fail(message, code) {
  process.stderr.write(`new-worktree: ${message}\n`);
  return code;
}

function mainGit(mainRoot) {
  return (args) =>
    (
      spawnSync("git", ["-C", mainRoot, ...args], { encoding: "utf8" })
        .stdout ?? ""
    ).trim();
}

function afterCreate({ mainRoot, path }) {
  try {
    if (ensureSkillsLink(path))
      process.stdout.write("==> restored the .agents/skills symlink\n");
  } catch (error) {
    return error.message;
  }
  const bin = huskyBin({ exists: existsSync, mainRoot });
  if (bin === null)
    return "no husky binary found in the main checkout; run pnpm install --frozen-lockfile there";
  const git = mainGit(mainRoot);
  const before = git(["config", "--get", "core.hooksPath"]);
  process.stdout.write("==> install the Husky wrappers\n");
  const status = exec({ args: [], cmd: bin, cwd: path });
  if (restoreHooksPath({ before, git }))
    process.stdout.write(`==> kept the absolute core.hooksPath ${before}\n`);
  return status === 0 ? null : "husky failed";
}

function runPlan({ mainRoot, options, path, steps }) {
  for (const [index, step] of steps.entries()) {
    process.stdout.write(`==> ${step.label}\n`);
    if (exec(step) !== 0) return fail(`step failed: ${step.label}`, EXIT_FAIL);
    if (index === 1) {
      const problem = afterCreate({ mainRoot, path });
      if (problem) return fail(problem, EXIT_FAIL);
    }
  }
  process.stdout.write(`${guidance(path, options).join("\n")}\n`);
  return 0;
}

function main(argv) {
  const parsed = parseArgs(argv);
  if (parsed.error) return fail(parsed.error, EXIT_USAGE);
  const { options } = parsed;
  if (options.help) {
    process.stdout.write(
      "Usage: pnpm new:worktree <topic> [--branch <name>] [--base origin/dev] [--install] [--api] [--dry-run]\n"
    );
    return 0;
  }
  const common = spawnSync(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { encoding: "utf8" }
  );
  if (common.status !== 0)
    return fail("run it inside the repository", EXIT_USAGE);
  const mainRoot = mainRootFrom(common.stdout.trim(), process.cwd());
  const { path, steps } = buildPlan({ home: homedir(), mainRoot, options });
  if ((options.install || options.api) && !existsSync(HEAVY))
    return fail(`${HEAVY} not found`, EXIT_USAGE);
  if (options.dryRun) {
    for (const step of steps)
      process.stdout.write(
        `${step.label}: ${step.cmd} ${step.args.join(" ")}\n`
      );
    process.stdout.write("husky: install the commit hooks in the worktree\n");
    return 0;
  }
  if (existsSync(path)) return fail(`${path} already exists`, EXIT_USAGE);
  return runPlan({ mainRoot, options, path, steps });
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  process.exitCode = main(process.argv.slice(2));
