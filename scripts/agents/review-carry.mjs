// Carries a clean review from one PR head to a later head when the only change
// is a merge of dev (#3142). Used by attest.mjs --carry-from.
//
// A review stays valid for head B (reviewed at head A) only when ALL hold:
//   1. A is on B's first-parent chain, and every commit after A on that chain
//      is a merge with exactly two parents whose second parent is already on
//      origin/dev (no new commit by anyone else's hand);
//   2. the PR's own diff (merge base with origin/dev .. head) has the same
//      `git patch-id --verbatim` (whitespace counts) at A and at B, so a conflict resolution that
//      touched PR content, or a regenerated file that differs, refuses.
// Every git error fails closed with a reason. Nothing here writes anything.

import { spawnSync } from "node:child_process";
import { cleanVerdict, recordsIn, saidAt } from "./review-gate.mjs";

const FULL_SHA = /^[0-9a-f]{40}$/u;
const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const PATCH_ID = /^[0-9a-f]{40,64}$/u;
const WHITESPACE = /\s+/u;
const BOT_LOGIN = /\[bot\]$/u;
const GIT_TIMEOUT_MS = 60_000;
const GIT_MAX_BUFFER = 256 * 1024 * 1024;

export function defaultGit(args, { cwd, input } = {}) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    input,
    maxBuffer: GIT_MAX_BUFFER,
    timeout: GIT_TIMEOUT_MS,
  });
  return {
    status: result.status ?? 1,
    stderr: result.stderr ?? "",
    stdout: result.stdout ?? "",
  };
}

const firstLine = (text) => String(text).trim().split("\n")[0] ?? "";

/** Verbatim patch-id of the PR's own diff at `head`, or { reason }. */
export function ownPatchId(git, base, head) {
  const mergeBase = git(["merge-base", base, head]);
  const point = mergeBase.stdout.trim();
  if (mergeBase.status !== 0 || !FULL_SHA.test(point))
    return { reason: `no merge base between ${base} and ${head}` };
  const diff = git([
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--binary",
    point,
    head,
  ]);
  if (diff.status !== 0)
    return { reason: `git diff failed for ${head}: ${firstLine(diff.stderr)}` };
  if (diff.stdout.trim() === "")
    return { reason: `the PR's own diff at ${head} is empty` };
  const id = git(["patch-id", "--verbatim"], { input: diff.stdout });
  const value = id.stdout.trim().split(WHITESPACE)[0];
  if (id.status !== 0 || !PATCH_ID.test(value ?? ""))
    return {
      reason: `git patch-id failed for ${head}: ${firstLine(id.stderr)}`,
    };
  return { id: value };
}

/** Every commit on the branch line after `from` is a dev merge: { merges } or { reason }. */
/**
 * Why one merge commit is not a plain, clean merge of dev, or null: a single
 * merge base, the second parent on dev's first-parent line, and a tree equal to
 * the clean `git merge-tree` result (so no evil merge or edit hides in it).
 */
function mergeFlaw(git, sha, [first, second], devLine) {
  if (!devLine.has(second))
    return `merge ${sha} brings in ${second}, which is not on the first-parent line of dev`;
  const bases = git(["merge-base", "--all", first, second]);
  if (bases.status !== 0 || bases.stdout.trim().split("\n").length !== 1)
    return `merge ${sha} has no single merge base (a criss-cross or unrelated history): needs its own review`;
  const clean = git(["merge-tree", "--write-tree", first, second]);
  if (clean.status !== 0)
    return `merge ${sha} conflicts when redone (${firstLine(clean.stderr || clean.stdout)}): a resolution is new work, needs its own review`;
  const actual = git(["rev-parse", `${sha}^{tree}`]).stdout.trim();
  if (firstLine(clean.stdout) !== actual)
    return `merge ${sha} has a tree that differs from a clean merge of its parents: it changed content`;
  return null;
}

function checkChain(git, { base, commits, from, to }) {
  const line = git(["rev-list", "--first-parent", base]);
  if (line.status !== 0)
    return {
      reason: `git rev-list failed for ${base}: ${firstLine(line.stderr)}`,
    };
  const devLine = new Set(line.stdout.trim().split("\n"));
  let expected = from;
  const merges = [];
  // The walk runs newest first; check each link back down to `from`.
  for (const [sha, ...parents] of [...commits].reverse()) {
    if (parents.length !== 2)
      return {
        reason: `commit ${sha} is not a two-parent merge: new work needs its own review`,
      };
    if (parents[0] !== expected)
      return {
        reason: `commit ${sha} does not continue from ${expected} on its first parent`,
      };
    if (git(["merge-base", "--is-ancestor", parents[1], base]).status !== 0)
      return {
        reason: `merge ${sha} brings in ${parents[1]}, which is not on ${base}`,
      };
    const flaw = mergeFlaw(git, sha, parents, devLine);
    if (flaw) return { reason: flaw };
    merges.push(sha);
    expected = sha;
  }
  if (expected !== to)
    return { reason: `the merge chain ends at ${expected}, not ${to}` };
  return { merges };
}

/** Why the two heads cannot be compared, or null. */
function presenceProblem(git, { from, to, base }) {
  if (!(FULL_SHA.test(from) && FULL_SHA.test(to)))
    return "both heads must be full 40-character shas";
  for (const sha of [from, to]) {
    if (git(["cat-file", "-e", `${sha}^{commit}`]).status !== 0)
      return `commit ${sha} is not in this clone; fetch the PR branch first`;
  }
  if (
    git(["rev-parse", "--verify", "--quiet", `${base}^{commit}`]).status !== 0
  )
    return `${base} is not in this clone; run git fetch origin dev`;
  if (from === to) return "the heads are the same; nothing to carry";
  if (git(["merge-base", "--is-ancestor", from, to]).status !== 0)
    return `${from} is not an ancestor of ${to}: the branch was rewritten, review the live head`;
  return null;
}

/**
 * { ok: true, patchId, merges } when head `to` carries the review of `from`;
 * { ok: false, reason } otherwise (also on any git error).
 */
export function verifyCarry(git, { from, to, base = "origin/dev" }) {
  const problem = presenceProblem(git, { base, from, to });
  if (problem) return { ok: false, reason: problem };
  const walk = git([
    "rev-list",
    "--first-parent",
    "--parents",
    `${from}..${to}`,
  ]);
  if (walk.status !== 0)
    return {
      ok: false,
      reason: `git rev-list failed: ${firstLine(walk.stderr)}`,
    };
  const commits = walk.stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split(" "));
  if (commits.length === 0)
    return {
      ok: false,
      reason: `${to} adds no commit on the branch line after ${from}`,
    };
  const chain = checkChain(git, { base, commits, from, to });
  if (chain.reason) return { ok: false, reason: chain.reason };
  const { merges } = chain;
  const before = ownPatchId(git, base, from);
  if (!before.id) return { ok: false, reason: before.reason };
  const after = ownPatchId(git, base, to);
  if (!after.id) return { ok: false, reason: after.reason };
  if (before.id !== after.id)
    return {
      ok: false,
      reason: `the PR's own diff changed (patch-id ${before.id} at ${from}, ${after.id} at ${to}): a merge resolution touched PR content, so this head needs its own review`,
    };
  return { ok: true, merges, patchId: after.id };
}

const isBot = (user) =>
  user?.type === "Bot" || BOT_LOGIN.test(user?.login ?? "");

/**
 * The latest clean record per (kind, reviewer) for head `from` among member
 * comments and review bodies (also checking every head in `between`), or { reason } when none exists or any latest record blocks.
 */
export function cleanRecordsFor(sources, from, reviewer, between = []) {
  const heads = new Set([from, ...between]);
  const latest = new Map();
  const sorted = [...sources]
    .filter((c) => TRUSTED.has(c?.author_association) && !isBot(c?.user))
    .sort((a, b) => saidAt(a).localeCompare(saidAt(b)));
  for (const source of sorted)
    for (const record of recordsIn(source.body))
      if (record.reviewer && heads.has(record.head))
        latest.set(`${record.head}:${record.kind}:${record.reviewer}`, record);
  const all = [...latest.values()];
  const blocking = all.filter((r) => !cleanVerdict(r.verdict, r.head));
  if (blocking.length > 0)
    return {
      reason: `the review of ${blocking.map((r) => `${r.head} by ${r.reviewer}`).join(", ")} is not clean`,
    };
  const records = all.filter((r) => r.head === from);
  if (!records.some((r) => r.reviewer === reviewer.toLowerCase()))
    return { reason: `no clean review record by ${reviewer} for ${from}` };
  return { records };
}

/** The comment that carries one record to the new head. */
export function carriedRecordBody(record, { from, to, patchId, merges }) {
  const heading =
    record.kind === "cross"
      ? `**Cross-family review: ${record.reviewer}**`
      : "**Fresh-context review**";
  return [
    heading,
    `Reviewer: ${record.reviewer}`,
    `Head: ${to}`,
    `Carried from: ${from} (the review there was clean; this record was written by attest --carry-from, not by a new review run)`,
    `Patch-id: ${patchId} (verbatim patch-id of the PR's own diff, identical at both heads)`,
    `Merge commits since the reviewed head: ${merges.join(", ")}; each merges only commits already on dev`,
    "Verdict: no blocking findings",
    "",
  ].join("\n");
}
