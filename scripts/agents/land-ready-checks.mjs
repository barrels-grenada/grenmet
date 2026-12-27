// What a person looks at before landing and land.mjs does not check, for the
// sweeper that runs with nobody watching (land-ready.mjs). Every function
// returns the reason to wait, or "" when there is none.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  cleanVerdict,
  filePaths,
  memberRecords,
  parseRecord,
} from "./review-gate.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const RED_LIMIT_MS = 2 * 60 * 60 * 1000;
const RELATIVE_IMPORT = /\bfrom\s+"(\.{1,2}\/[^"]+)"/gu;
const CODEX_COMMENT =
  /^\*\*Codex read-only review \(fresh context\)\*\* at `([0-9a-f]{40})`/u;
const CODEX_REFUSED = /^Review: completed; verdict: changes_requested/mu;
export const PLAN_FILE = "scripts/ci/ui-smoke/plan.mjs";
// Files the sweeper runs without importing them.
const STARTED = [
  "scripts/agents/app-token.mjs",
  "scripts/agents/gh-as-app",
  PLAN_FILE,
];

/**
 * docs/agents/workflow.md, "While Staging Smoke is red": after two hours only
 * three kinds of work may enter the queue, and a person picks those.
 * `runs` is newest first.
 */
export function smokeProblem(runs, now) {
  const done = (runs ?? []).filter(
    (run) => run.status === "completed" && run.conclusion !== "cancelled"
  );
  if (done.length === 0) return "the Staging Smoke runs could not be read";
  const green = done.findIndex((run) => run.conclusion === "success");
  if (green === 0) return "";
  // No green run in the list: red for longer than the list goes back.
  const first = done.at(green === -1 ? -1 : green - 1);
  const since = Date.parse(first.updated_at ?? "");
  if (green !== -1 && now - since <= RED_LIMIT_MS) return "";
  return `Staging Smoke is red since ${first.updated_at}; only its repair, a repair of dev or a hotfix may land, and a person lands those`;
}

/** Inline comments on this head that nobody has answered. */
function openInline(comments, head) {
  const answered = new Set(comments.map((comment) => comment.in_reply_to_id));
  return comments.filter(
    (comment) =>
      !(comment.in_reply_to_id || answered.has(comment.id)) &&
      comment.commit_id?.toLowerCase() === head
  ).length;
}

/** True for Codex's finished comment on this head that asks for changes. */
const codexRefused = (body, head) =>
  CODEX_COMMENT.exec(body)?.[1] === head && CODEX_REFUSED.test(body);

/** The plain member comment that no later review of this head has read, or "". */
function unreadComment(entries, head) {
  const read = entries.findLastIndex(
    ({ record }) => record?.kind === "fresh" && record.head === head
  );
  // An approval without words says nothing.
  const plain = entries
    .slice(read + 1)
    .findLast(
      ({ body, record }) => !(record || CODEX_COMMENT.test(body)) && body.trim()
    );
  return plain?.url ?? "";
}

/** A remark about this head that a person still has to answer. */
export function openRemark(data) {
  const head = data.head.toLowerCase();
  const inline = openInline(data.reviewComments, head);
  if (inline > 0) return `${inline} inline comment(s) without an answer`;

  const entries = memberRecords(data).map(({ body, html_url: url }) => ({
    body: body ?? "",
    record: parseRecord(body ?? ""),
    url,
  }));
  const refused = entries.find(({ body }) => codexRefused(body, head));
  if (refused) return `Codex asked for changes: ${refused.url}`;

  const cross = new Map(
    entries
      .filter(({ record }) => record?.kind === "cross" && record.head === head)
      .map(({ record }) => [record.reviewer, record])
  );
  for (const record of cross.values())
    if (!cleanVerdict(record.verdict, record.head))
      return `the cross-family review by ${record.reviewer} is not clean`;

  const unread = unreadComment(entries, head);
  return unread ? `a comment after the last review: ${unread}` : "";
}

/** The repository files that run when `entry` runs, tests left out. */
export function toolFiles(
  entry = "scripts/agents/land-ready.mjs",
  root = ROOT
) {
  const seen = new Set();
  const waiting = [entry, ...STARTED];
  while (waiting.length > 0) {
    const path = waiting.pop();
    if (seen.has(path)) continue;
    seen.add(path);
    const text = readFileSync(join(root, path), "utf8");
    for (const [, target] of text.matchAll(RELATIVE_IMPORT)) {
      const next = relative(root, join(root, dirname(path), target));
      if (existsSync(join(root, next))) waiting.push(next);
    }
  }
  return seen;
}

/** The checkout moves by hand; old landing rules must not go on landing. */
export function staleProblem(files, { root = ROOT, spawn = spawnSync } = {}) {
  const git = (args) => spawn("git", args, { cwd: root, encoding: "utf8" });
  if (git(["fetch", "-q", "origin", "dev"]).status !== 0)
    return "origin/dev could not be fetched";
  const diff = git(["diff", "--name-only", "origin/dev", "--", ...files]);
  if (diff.status !== 0) return "the checkout could not be compared with dev";
  const changed = diff.stdout.split("\n").filter(Boolean);
  return changed.length > 0
    ? `this checkout has other landing tools than dev (${changed.slice(0, 3).join(", ")}); read the change, then move the checkout`
    : "";
}

/** A PR that changes the landing tools is not landed by them. */
export function ownToolProblem(data, tools) {
  const touched = filePaths(data.files).filter((path) => tools.has(path));
  return touched.length > 0
    ? `it changes the landing tools (${touched[0]}), the lead lands it`
    : "";
}
