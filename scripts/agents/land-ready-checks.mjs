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
  parseRecord,
  recordsIn,
  saidAt,
  trusted,
} from "./review-gate.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const RED_LIMIT_MS = 2 * 60 * 60 * 1000;
const SMOKE_JOBS = ["Smoke test staging", "Staging journeys"];
const FAILED_DEPLOY_JOB = "Report failed staging deploy";
const REVIEWERS = ["code-reviewer", "security-reviewer"];
const RELATIVE_IMPORT = /\bfrom\s+"(\.{1,2}\/[^"]+)"/gu;
const CODEX_COMMENT =
  /^\*\*Codex read-only review \(fresh context\)\*\* at `([0-9a-f]{40})`/u;
const CODEX_REFUSED = /^Review: completed; verdict: changes_requested/mu;
export const FACTORY_LOGIN = "barrels-factory[bot]";
export const PLAN_FILE = "scripts/ci/ui-smoke/plan.mjs";
// Files the sweeper runs or reads without importing them.
const STARTED = [
  "apps/api/fastapi/module-tiers.json",
  "scripts/agents/app-token.mjs",
  "scripts/agents/gh-as-app",
  PLAN_FILE,
];

/**
 * What one Staging Smoke run says: "green", "red", "unknown" when its jobs cannot
 * be read, or "" for nothing. A run for a failed deploy ends with success too,
 * with the tests skipped, so its jobs decide. A red run that is started again
 * stays red until it is green.
 */
function smokeSays(run, jobsOf) {
  if (run.status !== "completed") return run.run_attempt > 1 ? "red" : "";
  if (run.conclusion === "cancelled") return "";
  if (run.conclusion !== "success") return "red";
  const ended = new Map(
    (jobsOf(run.id) ?? []).map((job) => [job.name, job.conclusion])
  );
  if (!SMOKE_JOBS.every((name) => ended.has(name))) return "unknown";
  if (ended.get(FAILED_DEPLOY_JOB) === "success") return "red";
  return SMOKE_JOBS.every((name) => ended.get(name) === "success")
    ? "green"
    : "";
}

/**
 * docs/agents/workflow.md, "While Staging Smoke is red": after two hours only
 * three kinds of work may enter the queue, and a person picks those.
 * `runs` is newest first; `jobsOf(id)` lists the jobs of one run.
 */
export function smokeProblem(runs, now, jobsOf) {
  let since = null;
  for (const run of runs ?? []) {
    const said = smokeSays(run, jobsOf);
    if (said === "unknown")
      return "the jobs of a Staging Smoke run could not be read";
    if (said === "red") since = run.created_at;
    if (said !== "green") continue;
    if (since === null || now - Date.parse(since) <= RED_LIMIT_MS) return "";
    break;
  }
  // No green run in the list: red for longer than the list goes back.
  return since === null
    ? "no finished Staging Smoke run could be read"
    : `Staging Smoke is red since ${since}; only its repair, a repair of dev or a hotfix may land, and a person lands those`;
}

/** True for Codex's finished comment on this head that asks for changes. */
const codexRefused = (body, head) =>
  CODEX_COMMENT.exec(body)?.[1] === head && CODEX_REFUSED.test(body);

/** True for a record that says "clean" for the head that it names. */
const isClean = (record) =>
  record !== null && cleanVerdict(record.verdict, record.head);

/**
 * The PR's data without the clean records of people who may not write to the
 * repository (`mayWrite(login)`): membership alone does not make a reviewer.
 * Their objections stay.
 */
export function onlyWritersApprove(data, mayWrite) {
  const counts = (entry) =>
    !(trusted(entry) && isClean(parseRecord(entry.body ?? ""))) ||
    mayWrite(entry.user.login);
  return {
    ...data,
    issueComments: data.issueComments.filter(counts),
    reviews: data.reviews.filter(counts),
  };
}

/** The reviewer whose whole clean record of this head an entry is, or null. */
function approver(entry, head) {
  const [record, ...others] = recordsIn(entry.body);
  const whole =
    trusted(entry) && others.length === 0 && isClean(record ?? null);
  return whole && record.head === head ? record.reviewer : null;
}

/**
 * Why a person has to look first, or "". It does not judge words: whatever a
 * member or the factory's App wrote or edited after a reviewer's clean record
 * waits, unless it is such a record itself. Only the automatic Codex review may
 * follow, when it does not ask for changes. `data.openThreads` is the number of
 * inline conversations that nobody has resolved.
 */
export function openRemark(data) {
  const head = data.head.toLowerCase();
  if (data.openThreads !== 0)
    return `${data.openThreads} inline conversation(s) not resolved`;

  const said = [
    ...data.issueComments,
    ...data.reviews,
    ...(data.reviewComments ?? []),
  ]
    .filter((entry) => trusted(entry) || entry.user?.login === FACTORY_LOGIN)
    .map((entry) => ({ ...entry, at: saidAt(entry), body: entry.body ?? "" }))
    .sort((a, b) => a.at.localeCompare(b.at));
  const refused = said.find(({ body }) => codexRefused(body, head));
  if (refused) return `Codex asked for changes: ${refused.html_url}`;

  // An objection to this head stands until the same reviewer clears it, also
  // when the approvals of the others came after it.
  const latest = new Map(
    said
      .flatMap((entry) =>
        recordsIn(entry.body).map((record) => ({
          ...record,
          url: entry.html_url,
        }))
      )
      .filter((record) => record.reviewer && record.head === head)
      .map((record) => [`${record.kind} ${record.reviewer}`, record])
  );
  for (const record of latest.values())
    if (!isClean(record))
      return `the review by ${record.reviewer} is not clean: ${record.url}`;

  // From the older one of the two approvals on.
  const read = Math.min(
    ...REVIEWERS.map((role) =>
      said.findLastIndex((entry) => approver(entry, head) === role)
    )
  );
  const later = said.slice(read + 1).find(
    (entry) =>
      // An approval without words says nothing.
      entry.body.trim() &&
      !approver(entry, head) &&
      !CODEX_COMMENT.test(entry.body)
  );
  return later ? `a comment after the last review: ${later.html_url}` : "";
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
