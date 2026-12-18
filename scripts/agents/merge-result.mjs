// What would dev look like after this PR merges? land.mjs asks before it runs
// the merge command, so a PR whose merge result is broken is refused here and
// not ejected from the merge queue minutes later (#4361).
//
// Two checks on the merge result of origin/dev and the PR head, computed with
// `git merge-tree --write-tree` (no working directory, no checkout):
//   1. the merged tree has more than one Alembic head (two PRs each added a
//      migration on the same parent);
//   2. dev and the PR both changed a generated file since their merge base
//      (migrations, openapi.json, the api-client gen/ tree, routes.md, the
//      endpoint ledger allowlist): the PR's copy was generated from a dev that
//      has moved, so it is stale even when git merges it cleanly.
// The fix for both is `node scripts/agents/merge-dev.mjs`.
//
// Fails closed: a git error is a problem, never a pass.

import { spawnSync } from "node:child_process";
import { findHeadsInTree } from "./merge-dev.mjs";

const FIX = "run node scripts/agents/merge-dev.mjs on the branch and push";
const API_DIR = "apps/api/fastapi";
const GENERATED_PREFIXES = [
  `${API_DIR}/alembic/versions/`,
  "packages/api-client/src/gen/",
];
const GENERATED_FILES = new Set([
  `${API_DIR}/openapi.json`,
  "docs/api/routes.md",
  `${API_DIR}/tests/endpoint_ledger_allowlist.txt`,
]);
const SHOWN = 4;
const OBJECT_ID = /^[0-9a-f]{40,64}$/u;

export function isGeneratedPath(path) {
  return (
    GENERATED_FILES.has(path) ||
    GENERATED_PREFIXES.some((prefix) => path.startsWith(prefix))
  );
}

function git(cwd, args) {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    out: (r.stdout ?? "").trim(),
    err: (r.stderr ?? "").trim(),
    status: r.status ?? 1,
  };
}

function names(cwd, args) {
  const r = git(cwd, ["diff", "--name-only", ...args]);
  if (r.status !== 0) throw new Error(`git diff ${args.join(" ")} failed`);
  return r.out.split("\n").filter(Boolean);
}

function shown(list) {
  const head = list.slice(0, SHOWN).join(", ");
  return list.length > SHOWN ? `${head} and ${list.length - SHOWN} more` : head;
}

/**
 * Both sides changed generated files (not necessarily the same file: a PR that
 * regenerated gen/ against an older openapi.json is stale when dev changed
 * openapi.json). Returns {dev, pr} lists, or null when one side is clean.
 */
export function generatedOverlap(devChanged, prChanged) {
  const dev = devChanged.filter(isGeneratedPath);
  const pr = prChanged.filter(isGeneratedPath);
  return dev.length > 0 && pr.length > 0 ? { dev, pr } : null;
}

/** "" when the merge result is fine, else the reason to refuse. */
export function mergeResultProblem({
  cwd = process.cwd(),
  head,
  number,
  base = "origin/dev",
  fetch = true,
} = {}) {
  try {
    if (fetch) {
      const f = git(cwd, ["fetch", "-q", "origin", "dev"]);
      if (f.status !== 0)
        return "could not fetch origin/dev to check the merge result";
    }
    if (git(cwd, ["cat-file", "-e", `${head}^{commit}`]).status !== 0) {
      const f = git(cwd, ["fetch", "-q", "origin", `pull/${number}/head`]);
      if (
        f.status !== 0 ||
        git(cwd, ["cat-file", "-e", `${head}^{commit}`]).status !== 0
      )
        return `could not fetch the PR head ${head} to check the merge result`;
    }
    const merged = git(cwd, ["merge-tree", "--write-tree", base, head]);
    const tree = merged.out.split("\n")[0];
    if (merged.status === 1)
      return `the merge result has conflicts with ${base}; ${FIX}`;
    if (merged.status !== 0 || !OBJECT_ID.test(tree))
      return `git merge-tree failed (${merged.err.split("\n")[0]}); the merge result is unknown`;
    const heads = findHeadsInTree(cwd, tree);
    if (heads.length > 0) {
      const detail = heads
        .map((h) => `${h.dir}: ${h.heads.map((x) => x.rev).join(" and ")}`)
        .join("; ");
      return `the merge result with dev has more than one Alembic head (${detail}); ${FIX}`;
    }
    const baseSha = git(cwd, ["merge-base", base, head]);
    if (baseSha.status !== 0)
      return "no merge base with dev; the merge result is unknown";
    const overlap = generatedOverlap(
      names(cwd, [`${baseSha.out}`, base]),
      names(cwd, [`${baseSha.out}`, head])
    );
    if (overlap)
      return `dev and this PR both changed generated files since their merge base (dev: ${shown(overlap.dev)}; PR: ${shown(overlap.pr)}); the PR's copies are stale; ${FIX}`;
    return "";
  } catch (error) {
    return `the merge result could not be checked (${error instanceof Error ? error.message : error}); ${FIX}`;
  }
}
