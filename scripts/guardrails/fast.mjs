#!/usr/bin/env node
// Cheap guardrails a builder runs before every push (#3144).
//
//   node scripts/guardrails/fast.mjs [--base <ref>] [--all] [--dry-run] [--worktree]
//
// Five generated-doc and budget checks used to fail only in CI, and each cost
// a full CI round: docs/env-reference.md out of date (#3131), an ADR citation
// with no record (#3113), a missing portfolio map row (#3116) and the Codex
// instruction budget (#3112, #3119). This runs the existing checks CI also
// runs (not all of CI's guardrails), only the ones the branch diff touches,
// in a few seconds.
//
// It reuses the existing checks (their scripts and guardrail tests) and keeps
// no rules of its own: this file only maps changed paths to the check that
// reads them. The diff is the branch against the merge base with origin/dev.
// When the diff cannot be computed every check runs.
//
// The checks read the working tree, but CI reads the committed branch. So the
// command REFUSES to run (exit 2) while the tree has uncommitted or untracked
// changes: commit or stash first, or an uncommitted fix would pass here and
// still fail in CI. `--worktree` opts in to checking the working tree anyway
// (to try an edit before committing); its pass is not a CI pass.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { envModules, resolveImport } from "../docs/env-reference.mjs";

export const REPO_ROOT = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  ".."
);
const DEFAULT_BASE = "origin/dev";
const TAIL_LINES = 40;
const NEWLINE = /\r?\n/u;

const ENV_SOURCE =
  /^(apps\/api\/fastapi\/src\/.+\.py|scripts\/production\/render-env\.py|docs\/env(-reference)?\.md|scripts\/docs\/env[^/]*)$/u;
const APP_DIRECTORY = /^(apps\/(?:web|pwa)\/[^/]+)\//u;
const IMPORT_SPECIFIER = /\bfrom\s*["']([^"']+)["']/gu;

/** Adds one app's env modules and the local modules they import to `inputs`. */
function addAppInputs(root, appDirectory, inputs) {
  const queue = envModules(root, appDirectory);
  while (queue.length) {
    const path = queue.pop();
    if (inputs.has(path)) continue;
    inputs.add(path);
    const source = readFileSync(join(root, path), "utf8");
    for (const [, specifier] of source.matchAll(IMPORT_SPECIFIER)) {
      const target = resolveImport(
        join(root, path),
        join(root, appDirectory),
        specifier
      );
      if (target) queue.push(target.slice(root.length + 1));
    }
  }
}

/**
 * Every file the env-reference generator can read on the web side: each app's
 * env module and, transitively, the local modules it imports (resolved by the
 * generator's own `resolveImport`). Derived from the tree, not a hand list.
 */
export function envInputs(root = REPO_ROOT) {
  const inputs = new Set();
  for (const group of ["apps/web", "apps/pwa"]) {
    const base = join(root, group);
    if (!existsSync(base)) continue;
    for (const app of readdirSync(base))
      addAppInputs(root, `${group}/${app}`, inputs);
  }
  return inputs;
}
const ADR_SOURCE = /(^docs\/|\.md$)/u;
const ROUTES_SOURCE =
  /^(apps\/api\/fastapi\/openapi\.json|docs\/api\/routes\.md|scripts\/api\/)/u;
const PORTFOLIO_SOURCE =
  /^(docs\/portfolio\/|README\.md$|AGENTS\.md$|docs\/technical-overview\.md$|docs\/quality-score\.md$|docs\/strategy\/|docs\/exec-plans\/|docs\/adr\/0009-)/u;
const AGENT_CONFIG_SOURCE =
  /(^|\/)AGENTS\.md$|^(\.claude\/|\.codex\/|\.agents\/|docs\/agents\/|skills-lock\.json$)/u;

/**
 * One entry per check: `triggers(change)` says whether the diff touches what
 * the check reads, `command` is the exact command CI-side tooling already runs.
 * `change` is `{ paths, structural }`: every changed path, and the paths that
 * were added, deleted, renamed or are untracked (a new surface needs a row).
 */
export const CHECKS = [
  {
    id: "env-reference",
    why: "docs/env-reference.md",
    triggers: ({ paths, root = REPO_ROOT }) => {
      if (paths.some((path) => ENV_SOURCE.test(path))) return true;
      if (!paths.some((path) => APP_DIRECTORY.test(path))) return false;
      const inputs = envInputs(root);
      return paths.some((path) => inputs.has(path));
    },
    command: ["node", ["scripts/docs/env-reference.mjs", "--check"]],
  },
  {
    id: "adr-index",
    why: "ADR citations and index",
    triggers: ({ paths }) => paths.some((path) => ADR_SOURCE.test(path)),
    command: ["node", ["--test", "scripts/guardrails/adr-index.test.mjs"]],
  },
  {
    id: "api-routes",
    why: "docs/api/routes.md",
    triggers: ({ paths }) => paths.some((path) => ROUTES_SOURCE.test(path)),
    command: ["node", ["scripts/api/generate-route-index.mjs", "--check"]],
  },
  {
    id: "portfolio-map",
    why: "docs/portfolio delivery map",
    triggers: ({ paths, structural }) =>
      structural.length > 0 ||
      paths.some((path) => PORTFOLIO_SOURCE.test(path)),
    command: ["node", ["scripts/docs/check-portfolio-coverage.mjs"]],
  },
  {
    id: "agent-config",
    why: "AGENTS.md chain and the Codex byte budget",
    // A deleted or renamed path can break a Where-to-Look row, so any
    // deletion or rename runs it too.
    triggers: ({ paths, deleted = [] }) =>
      deleted.length > 0 ||
      paths.some((path) => AGENT_CONFIG_SOURCE.test(path)),
    command: [
      "node",
      ["--test", "scripts/guardrails/check-agent-config.test.mjs"],
    ],
  },
  {
    id: "blast-radius",
    why: "committed range against the merge base",
    // Any committed change; skipped when there is nothing committed yet.
    triggers: ({ committed }) => committed,
    command: ({ mergeBase }) => [
      "node",
      [
        "scripts/guardrails/check-blast-radius.mjs",
        "--base",
        mergeBase,
        "--head",
        "HEAD",
      ],
    ],
  },
];

const git = (args, cwd) =>
  spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });

const splitZ = (text) => text.split("\0").filter(Boolean);

/**
 * The branch diff: `{ mergeBase, paths, structural, committed }`, or `null`
 * when it cannot be computed (no such base, no git).
 */
export function branchDiff(base = DEFAULT_BASE, cwd = REPO_ROOT) {
  const mergeBase = git(["merge-base", base, "HEAD"], cwd);
  if (mergeBase.status !== 0) return null;
  const sha = mergeBase.stdout.trim();
  const status = git(["diff", "--name-status", "-z", "--no-renames", sha], cwd);
  const untracked = git(
    ["ls-files", "--others", "--exclude-standard", "-z"],
    cwd
  );
  const head = git(["rev-parse", "HEAD"], cwd);
  const uncommitted = git(["diff", "--name-only", "-z", "HEAD"], cwd);
  const dirty = [...splitZ(uncommitted.stdout), ...splitZ(untracked.stdout)];
  if (status.status !== 0 || untracked.status !== 0) return null;
  const paths = new Set();
  const structural = new Set();
  const deleted = new Set();
  const tokens = splitZ(status.stdout);
  for (let index = 0; index < tokens.length - 1; index += 2) {
    const [code, path] = [tokens[index], tokens[index + 1]];
    paths.add(path);
    if (code !== "M") structural.add(path);
    if (code === "D") deleted.add(path);
  }
  for (const path of splitZ(untracked.stdout)) {
    paths.add(path);
    structural.add(path);
  }
  return {
    mergeBase: sha,
    paths: [...paths],
    structural: [...structural],
    deleted: [...deleted],
    dirty: dirty.length > 0,
    root: cwd,
    committed: head.stdout.trim() !== sha,
  };
}

/** The checks a diff touches (every check when `change` is `null` or `all`). */
export function selectFast(change, { all = false } = {}) {
  if (all || change === null) return [...CHECKS];
  return CHECKS.filter((check) => check.triggers(change));
}

const commandOf = (check, change) =>
  typeof check.command === "function"
    ? check.command(change ?? {})
    : check.command;

/** Runs one check; `{ id, ok, seconds, output }`. */
export function runCheck(check, change, cwd = REPO_ROOT) {
  const [program, args] = commandOf(check, change);
  const started = Date.now();
  // Inside a `node --test` run a child `node --test` inherits this variable
  // and silently runs nothing; the checks must really run.
  const env = { ...process.env, NODE_TEST_CONTEXT: undefined };
  const result = spawnSync(program, args, {
    cwd,
    env,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    id: check.id,
    ok: result.status === 0,
    seconds: (Date.now() - started) / 1000,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

export class DirtyTreeError extends Error {}

/** Runs the selected checks; returns every result. Prints a one-line verdict each. */
export function runFast({
  base = DEFAULT_BASE,
  all = false,
  dryRun = false,
  worktree = false,
  cwd = REPO_ROOT,
  log = console.log,
} = {}) {
  const change = branchDiff(base, cwd);
  if (change === null)
    log(`guardrails:fast: cannot diff against ${base}; running every check.`);
  if (change?.dirty && !worktree)
    throw new DirtyTreeError(
      "guardrails:fast: uncommitted or untracked changes. The checks read the working tree but CI reads the committed branch, so commit or stash first (or pass --worktree to check the working tree anyway)."
    );
  const selected = selectFast(change, { all });
  const skipped = CHECKS.filter((check) => !selected.includes(check));
  const results = [];
  for (const check of selected) {
    if (dryRun) {
      log(`would run ${check.id} (${check.why})`);
      continue;
    }
    const result = runCheck(check, change, cwd);
    results.push(result);
    log(
      `${result.ok ? "ok  " : "FAIL"} ${check.id} (${result.seconds.toFixed(1)}s)`
    );
    if (!result.ok)
      log(
        result.output
          .trimEnd()
          .split(NEWLINE)
          .slice(-TAIL_LINES)
          .map((line) => `     ${line}`)
          .join("\n")
      );
  }
  if (skipped.length)
    log(`not touched by this diff: ${skipped.map((c) => c.id).join(", ")}`);
  return results;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const baseIndex = args.indexOf("--base");
  const known = new Set(["--all", "--dry-run", "--base", "--worktree"]);
  const unknown = args.filter(
    (arg, index) =>
      !(known.has(arg) || (baseIndex !== -1 && index === baseIndex + 1))
  );
  if (unknown.length || (baseIndex !== -1 && !args[baseIndex + 1])) {
    console.error(
      "Usage: node scripts/guardrails/fast.mjs [--base <ref>] [--all] [--dry-run] [--worktree]"
    );
    process.exit(2);
  }
  const started = Date.now();
  let results;
  try {
    results = runFast({
      base: baseIndex === -1 ? DEFAULT_BASE : args[baseIndex + 1],
      all: args.includes("--all"),
      dryRun: args.includes("--dry-run"),
      worktree: args.includes("--worktree"),
    });
  } catch (error) {
    if (!(error instanceof DirtyTreeError)) throw error;
    console.error(error.message);
    process.exit(2);
  }
  const failed = results.filter((result) => !result.ok);
  console.log(
    failed.length
      ? `guardrails:fast failed: ${failed.map((r) => r.id).join(", ")}. CI would fail the same way.`
      : `guardrails:fast passed in ${((Date.now() - started) / 1000).toFixed(1)}s.`
  );
  process.exit(failed.length ? 1 : 0);
}
