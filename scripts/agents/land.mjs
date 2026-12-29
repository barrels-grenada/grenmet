#!/usr/bin/env node
// Is this pull request into dev ready to merge, and (with --merge) merge it.
// One command for the pipeline the coordinator typed by hand: head, merge
// state, risk label, check counts, the Security review line, inline review
// comments on the head, owner-merge and agent-rules paths, one verdict line.
//
// Usage: node scripts/agents/land.mjs <pr> [--gate] [--merge [--no-wait]] [--json] [--head <sha>]
//          [--repo owner/name]
//
// Read-only unless --merge is given (only --merge ever disarms auto-merge). The line after the verdict says what the
// review gate (scripts/agents/review-gate.mjs) found: `--gate` runs it,
// otherwise it reads "Gate: not run".
//
// --merge merges only when the verdict is READY and the review gate passes
// for the same head; there are no exceptions: the gate's own verdict decides.
// It then reads base and head once more, runs
// `gh pr merge <pr> --repo <repo> --merge --match-head-commit <full head sha>`,
// re-reads the PR and prints `MERGED <time>`. Where dev has a merge queue that
// command enqueues the PR; land then waits (up to 9 min, under the
// 10-minute foreground limit) for the queue to
// merge it and prints `QUEUED ...` (exit 4) if it is still queued; with --no-wait it
// stops as soon as GitHub shows the PR in the queue. It never merges a PR that
// touches an owner-merge path, never arms auto-merge and never merges into
// anything but dev. Every GitHub call goes through `gh`.
//
// Before the merge command it also reads (a) the PR timeline: a PR whose newest
// queue event is `removed_from_merge_queue` prints `EJECTED` with the failed
// merge-group run and jobs and is BLOCKED (unless only a network fault or a
// time limit broke that run: then the same head may be queued once more), and (b) the merge result with dev
// (`git merge-tree --write-tree`, merge-result.mjs): more than one Alembic
// head, or dev and the PR both changing generated files, is BLOCKED and names
// merge-dev.mjs as the fix.
//
// Exit codes: 0 READY (or MERGED), 1 BLOCKED or a refused merge or a failed
//             gate, 2 usage or GitHub read error, 3 OWNER-MERGE, 4 WAIT,
//             5 a merge was tried and is not confirmed.
//
// Rules it reuses instead of copying: the staging gate's `hasSecurityReview`
// (scripts/ops/promote-staging.mjs), the merge hook's own path lists and
// review-line check (.claude/hooks/block-dangerous-git.mjs, read-only), and
// the review gate's risk-label and path classification
// (scripts/agents/review-gate.mjs). The verdict itself does not read review
// records, commit trailers or required check names:
// the review gate does, which is why --merge runs it.

import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  findBlockedPattern,
  findUnfinishedRequiredCheck,
  lookupHeadChecks,
  lookupLiveRequiredChecks,
  lookupMergeFiles,
  missingReviewLines,
  requiredCheckNames,
} from "../../.claude/hooks/block-dangerous-git.mjs";
import { riskTier } from "../guardrails/risk-tier.mjs";
import { baseChangeProblem } from "../lib/base-change.mjs";
import { newestChecks, startOf } from "../lib/newest-checks.mjs";
import { describeEjection, readEjection } from "../lib/queue-ejection.mjs";
import { GRENMET_REPO } from "../lib/repo.mjs";
import { hasSecurityReview } from "../ops/promote-staging.mjs";
import { mergeResultProblem } from "./merge-result.mjs";
import { requiredContexts } from "./pr-queue.mjs";
import {
  checkRiskTier,
  classifyPath,
  readCodeowners,
  resolveBase,
  riskLabel,
  runGate,
  stripComments,
} from "./review-gate.mjs";
import { cleanupAfterMerge } from "./worktree-clean.mjs";

export const DEFAULT_REPO = GRENMET_REPO;
export const EXIT = {
  BLOCKED: 1,
  MERGE_UNCONFIRMED: 5,
  OWNER_MERGE: 3,
  READY: 0,
  USAGE: 2,
  WAIT: 4,
};
// Agents merge into dev only; the owner merges staging and main.
const BASE = "dev";
const PULL_FIELDS =
  "number,title,state,isDraft,baseRefName,headRefOid,mergeStateStatus,labels,body,changedFiles,mergedAt";
const CHECK_FIELDS = "name,state,bucket,workflow,startedAt,link";
// With a merge queue on dev the merge command enqueues; wait this long for the
// queue to merge the PR (group build time dominates), then report QUEUED.
const QUEUE_WAIT_MINUTES = 9;
const QUEUE_POLL_SECONDS = 30;
// Right after the command GitHub can lag before it shows the queue entry.
const QUEUE_GRACE_POLLS = 2;
const QUEUE_GRACE_SECONDS = 3;
// Before the merge command: wait for a check run a body edit re-triggered
// ("Apply risk tier" runs again on every edit) to start and finish.
const SETTLE_POLL_SECONDS = 15;
const SETTLE_MAX_POLLS = 20;
const SETTLE_GRACE_POLLS = 8;
const GH_TIMEOUT_MS = 60_000;
const GH_MAX_BUFFER = 64 * 1024 * 1024;
// GitHub works out a PR's merge state on first request and answers UNKNOWN
// until it has; ask again a few times before reporting that.
const MERGE_STATE_RETRIES = 3;
const MERGE_STATE_PAUSE_MS = 2000;
const FAILED_MARK = /\(failed\)/u;
const FULL_SHA = /^[0-9a-f]{40}$/iu;
const PR_NUMBER = /^[1-9]\d*$/u;
const REPO_SLUG = /^[\w.-]+\/[\w.-]+$/u;
const NO_CHECKS = /no checks reported/iu;
// Any line that starts a Security review statement, valid or not.
const REVIEW_LINE_START = /^[ \t]*security review:/iu;
const NAMED_REVIEW = /\(([^(),\n]+),\s*([0-9a-f]{40})\)/iu;
const LINE_BREAK = /\r?\n/u;
const LINE_WITH_ENDING = /[^\n]*\n|[^\n]+$/gu;
const FENCE = /^[ \t]*(`{3,}|~{3,})/u;
// GitHub merge states that do not stop a merge by themselves.
const MERGEABLE_STATES = new Set(["CLEAN", "HAS_HOOKS", "UNSTABLE"]);
const FAILED_STATES = new Set([
  "ACTION_REQUIRED",
  "ERROR",
  "FAILURE",
  "STARTUP_FAILURE",
  "TIMED_OUT",
]);
const SKIPPED_STATES = new Set(["NEUTRAL", "SKIPPED"]);
const BUCKETS = ["pass", "fail", "cancel", "pending", "skipping"];
// How much untrusted text (titles, comment lines, names) one line may print.
const TEXT_LIMIT = 120;
const REVIEW_LINE_LIMIT = 200;
const NAMES_SHOWN = 12;
/** A non-required check pending longer than this is STALE and does not block (#3508). */
const STALE_MINUTES = 45;
const COMMENTS_SHOWN = 20;
const PATHS_SHOWN = 10;
const LABEL_WIDTH = 10;
const PATH_LIMIT = 200;
const HOOK_MESSAGE_LIMIT = 300;
// Characters that could redraw the terminal, start a new line, hide inside a
// name or reorder what a reader sees: control characters, the Arabic letter
// mark, zero-width and direction marks, line and paragraph separators, the
// bidirectional overrides and isolates, and the byte order mark.
const LAST_CONTROL = 0x1f;
const DELETE = 0x7f;
const LAST_C1 = 0x9f;
const HIDDEN_RANGES = [
  [0x06_1c, 0x06_1c],
  [0x20_0b, 0x20_0f],
  [0x20_28, 0x20_2e],
  [0x20_66, 0x20_69],
  [0xfe_ff, 0xfe_ff],
];

function unsafeCode(code) {
  return (
    code <= LAST_CONTROL ||
    (code >= DELETE && code <= LAST_C1) ||
    HIDDEN_RANGES.some(([from, to]) => code >= from && code <= to)
  );
}

/** Every unsafe character becomes a space; the text stays on one line. */
function oneLine(text) {
  return [...String(text ?? "")]
    .map((char) => (unsafeCode(char.codePointAt(0)) ? " " : char))
    .join("");
}

/** Untrusted text made safe for one terminal line, and bounded in length. */
export function clean(text, limit = TEXT_LIMIT) {
  const safe = oneLine(text).trim();
  return safe.length > limit ? `${safe.slice(0, limit - 1)}…` : safe;
}

// The merge itself runs as the App barrels-factory (ADR-0084). Without its key
// the wrapper warns and uses the login of `gh`; with a key but no token it stops. Reads stay on plain `gh`: an App
// token cannot answer `gh api user`, which land-flow.mjs needs.
const GH_AS_APP = fileURLToPath(new URL("./gh-as-app", import.meta.url));
const APP_WARNING = /^gh-as-app: WARNING .*\n?/gmu;

/** Runs `gh`; tests pass their own runner with the same shape. */
export function defaultGh(args, { input } = {}) {
  const command = args.includes("--match-head-commit") ? GH_AS_APP : "gh";
  const result = spawnSync(command, args, {
    encoding: "utf8",
    input,
    maxBuffer: GH_MAX_BUFFER,
    timeout: GH_TIMEOUT_MS,
  });
  const stderr = result.stderr ?? "";
  for (const warning of stderr.match(APP_WARNING) ?? [])
    console.error(warning.trim());
  return {
    status: result.status ?? 1,
    stderr: stderr.replace(APP_WARNING, ""),
    stdout: result.stdout ?? "",
  };
}

function firstLine(text) {
  return clean(String(text ?? "").split(LINE_BREAK)[0]);
}

function ghJson(gh, args, what) {
  const result = gh(args);
  if (result.status !== 0)
    throw new Error(`${what} failed: ${firstLine(result.stderr)}`);
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Error(`${what} did not return JSON`);
  }
}

export function reviewedHead(value) {
  if (!FULL_SHA.test(value ?? ""))
    throw new Error("--head takes the full 40-character reviewed head sha");
  return value.toLowerCase();
}

export function parseArgs(argv) {
  const options = {
    gate: false,
    json: false,
    merge: false,
    repo: DEFAULT_REPO,
  };
  let number;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--merge") options.merge = true;
    else if (arg === "--json") options.json = true;
    else if (arg === "--gate") options.gate = true;
    else if (arg === "--no-wait") options.noWait = true;
    else if (arg === "--repo") options.repo = argv[++index] ?? "";
    else if (arg === "--head") options.head = reviewedHead(argv[++index]);
    else if (number === undefined && PR_NUMBER.test(arg)) number = Number(arg);
    else throw new Error(`unexpected argument '${clean(arg)}'`);
  }
  if (number === undefined) throw new Error("a pull request number is needed");
  if (!REPO_SLUG.test(options.repo)) throw new Error("--repo takes owner/name");
  return { ...options, number };
}

function loadChecks(gh, number, repo) {
  const result = gh([
    "pr",
    "checks",
    String(number),
    "--repo",
    repo,
    "--json",
    CHECK_FIELDS,
  ]);
  // `gh pr checks` exits non-zero for failing or pending checks on some
  // versions and still prints the list, so the output decides, not the code.
  try {
    const checks = JSON.parse(result.stdout);
    if (Array.isArray(checks)) return checks;
  } catch {
    // Not JSON: handled below.
  }
  if (NO_CHECKS.test(result.stderr)) return [];
  throw new Error(`gh pr checks failed: ${firstLine(result.stderr)}`);
}

/** Blocks this process for a moment; tests pass a no-op. */
function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function readPull(gh, target, wait) {
  const read = () =>
    ghJson(gh, ["pr", "view", ...target, "--json", PULL_FIELDS], "gh pr view");
  let pull = read();
  for (
    let attempt = 0;
    attempt < MERGE_STATE_RETRIES &&
    pull.state === "OPEN" &&
    pull.mergeStateStatus === "UNKNOWN";
    attempt++
  ) {
    wait(MERGE_STATE_PAUSE_MS);
    pull = read();
  }
  return pull;
}

/** Everything the report needs, read once for one PR. */
export function loadPull(number, repo, gh = defaultGh, wait = pause) {
  const target = [String(number), "--repo", repo];
  const pull = readPull(gh, target, wait);
  const baseGuard = baseChangeProblem(number, repo, pull.headRefOid, gh);
  const comments = ghJson(
    gh,
    [
      "api",
      `repos/${repo}/pulls/${number}/comments?per_page=100`,
      "--paginate",
      "--slurp",
    ],
    "reading the inline review comments"
  ).flat();
  // The base branch's current CODEOWNERS, as the review gate reads it.
  const api = (path) => ghJson(gh, ["api", path], "reading base CODEOWNERS");
  const base = `repos/${repo}`;
  const baseSha = resolveBase(api, base, pull.baseRefName);
  return {
    baseGuard,
    ownersOf: readCodeowners(api, base, baseSha),
    checks: loadChecks(gh, number, repo),
    comments,
    // The hook's own reader: the complete list, with the old name of a
    // renamed file, or null when GitHub cannot give all of it.
    files: lookupMergeFiles(target, (_command, args) => gh(args)),
    pull,
  };
}

function bucketOf(check) {
  if (BUCKETS.includes(check.bucket)) return check.bucket;
  const state = String(check.state ?? "").toUpperCase();
  if (state === "SUCCESS") return "pass";
  if (state === "CANCELLED") return "cancel";
  if (FAILED_STATES.has(state)) return "fail";
  return SKIPPED_STATES.has(state) ? "skipping" : "pending";
}

/**
 * Check counts by state, and the names that fail or still run. Only the newest
 * run of each check of a workflow counts: a rerun, or a new push or label event
 * that cancelled the run before it, leaves older runs that say nothing (#3522).
 */
export function summariseChecks(
  rawChecks,
  { required = requiredContexts(), now = Date.now() } = {}
) {
  const counts = Object.fromEntries(BUCKETS.map((bucket) => [bucket, 0]));
  const names = { cancel: [], fail: [], pending: [], stale: [] };
  // Only a check that is known not to be required can go stale; with no
  // required list nothing does, so an unreadable file keeps the old behaviour.
  const isStale = (check) => {
    if (required === null || required.has(check.name)) return false;
    const started = startOf(check, now);
    return started !== null && now - started > STALE_MINUTES * 60_000;
  };
  const checks = newestChecks(
    rawChecks,
    (check) => `${check.workflow ?? ""}\n${check.name}`
  );
  for (const check of checks) {
    const bucket = bucketOf(check);
    counts[bucket]++;
    if (bucket === "pending" && isStale(check)) {
      names.stale.push(clean(check.name));
    } else if (bucket in names) names[bucket].push(clean(check.name));
  }
  const unique = (list) => [...new Set(list)].sort();
  return {
    counts,
    failing: unique([...names.fail, ...names.cancel]),
    pending: unique(names.pending),
    stale: unique(names.stale),
    total: checks.length,
  };
}

const afterClose = (line) => line.slice(line.indexOf("-->") + 3);

/** True when the line leaves an HTML comment open at its end. */
function opensComment(line) {
  const start = line.lastIndexOf("<!--");
  return start !== -1 && !line.slice(start).includes("-->");
}

/**
 * For each line, whether it sits inside a fenced code block or an HTML
 * comment. Those are examples or hidden text, not the PR's own statement;
 * attest.mjs uses the same answer, so the two never disagree.
 */
export function quotedLines(lines) {
  const quoted = [];
  let fence = null;
  let comment = false;
  for (const line of lines) {
    const wasQuoted = fence !== null || comment;
    if (fence === null && !comment) {
      const opener = FENCE.exec(line)?.[1];
      if (opener) fence = opener[0];
      else comment = opensComment(line);
    } else if (fence === null) {
      comment = !line.includes("-->") || opensComment(afterClose(line));
    } else if (FENCE.exec(line)?.[1].startsWith(fence)) {
      fence = null;
    }
    quoted.push(wasQuoted || fence !== null);
  }
  return quoted;
}

/** The text without HTML comments and without fenced code blocks. */
function ownText(body) {
  const pieces =
    stripComments(String(body ?? "")).match(LINE_WITH_ENDING) ?? [];
  const quoted = quotedLines(pieces);
  return pieces.filter((_piece, index) => !quoted[index]).join("");
}

/**
 * The Security review line for this head. `present` needs the staging gate's
 * rule (`hasSecurityReview`) and the merge hook's stricter form
 * (`missingReviewLines`) to both accept it. Lines inside HTML comments or
 * fenced code blocks do not count.
 */
export function reviewLineState(body, head) {
  const text = ownText(body);
  const lines = text
    .split(LINE_BREAK)
    .filter((line) => REVIEW_LINE_START.test(line))
    .map((line) => line.trim());
  const named = lines.map((line) => ({
    line,
    match: NAMED_REVIEW.exec(line),
  }));
  const wanted = String(head ?? "").toLowerCase();
  const forHead = named.find(
    ({ match }) => match?.[2].toLowerCase() === wanted
  );
  const stagingGate = hasSecurityReview(text, head);
  const mergeHook = missingReviewLines(text, head).length === 0;
  return {
    line: forHead ? clean(forHead.line, REVIEW_LINE_LIMIT) : null,
    lines: lines.length,
    mergeHook,
    present: stagingGate && mergeHook,
    reviewer: forHead ? clean(forHead.match[1]) : null,
    stagingGate,
    staleHeads: [
      ...new Set(
        named
          .map(({ match }) => match?.[2].toLowerCase())
          .filter((sha) => sha !== undefined && sha !== wanted)
      ),
    ],
  };
}

function reviewProblem(review, head) {
  if (review.present) return null;
  const example = `Security review: no open findings (<reviewer>, ${head})`;
  if (review.stagingGate !== review.mergeHook)
    return `the Security review line names the head but not in the exact form both gates accept; it must read, alone on its line: ${example}`;
  if (review.staleHeads.length > 0)
    return `stale Security review line: it names ${review.staleHeads.join(", ")} but the head is ${head}; review this head, then run attest`;
  if (review.lines > 0)
    return `no valid Security review line for this head (${review.lines} such line(s) in the body, none names it in the accepted form); it must read, alone on its line: ${example}`;
  return `no Security review line for this head; after a clean review run attest to add: ${example}`;
}

/** Inline review comments made on the current head, first lines only. */
export function summariseComments(comments, head) {
  const wanted = String(head ?? "").toLowerCase();
  const onHead = comments.filter(
    (comment) => String(comment.original_commit_id).toLowerCase() === wanted
  );
  const top = onHead.filter((comment) => !comment.in_reply_to_id);
  return {
    earlier: comments.length - onHead.length,
    lines: top.slice(0, COMMENTS_SHOWN).map((comment) => {
      const text = String(comment.body ?? "")
        .split(LINE_BREAK)
        .map((line) => line.trim())
        .find((line) => line.length > 0 && !line.startsWith("<!--"));
      const where = `${clean(comment.path)}:${comment.line ?? comment.original_line ?? "?"}`;
      return `${clean(comment.user?.login ?? "unknown")} ${where} ${clean(text ?? "")}`;
    }),
    onHead: top.length,
    replies: onHead.length - top.length,
  };
}

/**
 * Changed paths reserved by CODEOWNERS or the merge hook. Paths
 * are classified as GitHub gave them and returned cleaned, so a file name
 * can never add a line or hidden text to the report.
 */
export function classifyPaths(files, head, classify = classifyPath) {
  const groups = { owner: [], refused: [], safety: [] };
  for (const path of [...new Set(files)]) {
    const shown = clean(path, PATH_LIMIT);
    const kind = classify(path, head);
    if (kind === "owner") groups.owner.push(shown);
    else if (kind === "agent-rules") groups.safety.push(shown);
    else if (kind !== "ordinary")
      groups.refused.push(
        `${shown}: ${clean(String(kind), HOOK_MESSAGE_LIMIT)}`
      );
  }
  return groups;
}

function stateProblems(pull) {
  const problems = [];
  if (pull.state === "MERGED")
    problems.push(`already merged at ${clean(pull.mergedAt)}`);
  else if (pull.state !== "OPEN") problems.push("the PR is closed");
  if (pull.baseRefName !== BASE)
    problems.push(
      `the base is '${clean(pull.baseRefName)}', not '${BASE}'; agents merge into dev only`
    );
  if (!FULL_SHA.test(pull.headRefOid ?? ""))
    problems.push("GitHub gave no full head sha");
  return problems;
}

function mergeStateProblems(pull) {
  const problems = [];
  if (pull.isDraft) problems.push("the PR is a draft (gh pr ready)");
  if (pull.mergeStateStatus === "DIRTY")
    problems.push("merge conflicts with dev");
  if (pull.mergeStateStatus === "BEHIND")
    problems.push("the branch is behind dev; bring dev in");
  return problems;
}

function checkProblems(checks) {
  return checks.failing.length > 0
    ? [
        `${checks.failing.length} failing check(s): ${shown(checks.failing).join(", ")}`,
      ]
    : [];
}

function shown(list, limit = NAMES_SHOWN) {
  return list.length > limit
    ? [...list.slice(0, limit), `and ${list.length - limit} more`]
    : list;
}

function waits(pull, checks) {
  const reasons = [];
  if (checks.total === 0) reasons.push("no checks reported on the head yet");
  if (checks.pending.length > 0)
    reasons.push(
      `${checks.pending.length} check(s) still running: ${shown(checks.pending).join(", ")}`
    );
  if (pull.mergeStateStatus === "UNKNOWN")
    reasons.push("GitHub is still working out the merge state");
  return reasons;
}

function riskCheck(files, labels) {
  const outcome = checkRiskTier({
    files: (files ?? []).map((filename) => ({ filename })),
    pull: { labels },
  });
  return {
    computed: files === null ? null : riskTier(files).tier,
    label: riskLabel(labels),
    problem: files !== null && outcome.status === "FAIL" ? outcome.summary : "",
    summary: files === null ? "paths unknown" : outcome.summary,
  };
}

function reviewNeed(risk, paths) {
  const why = [];
  if (risk.label === "high") why.push("risk:high");
  else if (risk.computed === "high") why.push("paths say risk:high");
  if (paths.safety.length > 0) why.push("agent-rules paths");
  return why;
}

/** The merge hook's own answer for the exact command --merge would run. */
function hookRefusal(pull, files, repo, find) {
  const hit = find(mergeArgs(pull.number, repo, pull.headRefOid).join(" "), {
    lookupBase: () => pull.baseRefName,
    lookupBody: () => String(pull.body ?? ""),
    lookupFiles: () => files,
    lookupHead: () => pull.headRefOid,
    // land reads the required checks itself (WAIT or BLOCKED before this
    // point), so the hook is asked about the PR, not about check state.
    required: [],
  });
  return hit === undefined
    ? null
    : `the merge hook refuses: ${clean(String(hit), HOOK_MESSAGE_LIMIT)}`;
}

/** The hook's answer, where a hook that fails to answer is a refusal. */
function askHook(pull, files, repo, find) {
  try {
    return hookRefusal(pull, files, repo, find);
  } catch (error) {
    return `the merge hook could not be asked (${clean(error instanceof Error ? error.message : error)}); a person must check this PR`;
  }
}

function mergeArgs(number, repo, head) {
  return [
    "gh",
    "pr",
    "merge",
    String(number),
    "--repo",
    repo,
    "--merge",
    "--match-head-commit",
    head,
  ];
}

function decide({ hard, owner, problems, waiting, lastChecks }) {
  if (hard.length > 0) return ["BLOCKED", hard.join("; ")];
  if (owner.length > 0)
    return ["OWNER-MERGE", shown(owner, PATHS_SHOWN).join(", ")];
  if (problems.length > 0) return ["BLOCKED", problems.join("; ")];
  if (waiting.length > 0) return ["WAIT", waiting.join("; ")];
  const late = lastChecks();
  return late ? ["BLOCKED", late] : ["READY", ""];
}

const VERDICT_EXIT = {
  BLOCKED: EXIT.BLOCKED,
  "OWNER-MERGE": EXIT.OWNER_MERGE,
  READY: EXIT.READY,
  WAIT: EXIT.WAIT,
};

/** One PR's data to the report and its verdict. Pure: no GitHub calls. */
export function evaluate(
  { pull, checks: rawChecks, comments, files, baseGuard, ownersOf },
  { repo = DEFAULT_REPO, find = findBlockedPattern } = {}
) {
  const head = pull.headRefOid;
  const checks = summariseChecks(rawChecks);
  // If the hook cannot be asked, nothing is known about the paths or the
  // merge: that is a refusal, never a pass.
  let hookError = "";
  let paths = { owner: [], refused: [], safety: [] };
  try {
    paths = classifyPaths(files ?? [], head, (path, sha) =>
      classifyPath(path, sha, find, ownersOf)
    );
  } catch (error) {
    hookError = `the merge hook could not be asked about the paths (${clean(error instanceof Error ? error.message : error)}); a person must check this PR`;
  }
  const risk = riskCheck(files, pull.labels ?? []);
  const review = reviewLineState(pull.body, head);
  const needed = reviewNeed(risk, paths);
  const problems = [
    ...mergeStateProblems(pull),
    ...(files === null
      ? ["the changed-file list is unavailable or incomplete"]
      : []),
    ...(ownersOf ? [] : ["base .github/CODEOWNERS unreadable or invalid"]),
    ...(hookError ? [hookError] : []),
    ...paths.refused.map((entry) => `the merge hook refuses ${entry}`),
    ...checkProblems(checks),
    ...(risk.problem ? [risk.problem] : []),
    ...(needed.length > 0 ? [reviewProblem(review, head)] : []),
  ].filter(Boolean);
  const waiting = waits(pull, checks);
  const [kind, reason] = decide({
    hard: [
      ...stateProblems(pull),
      ...(baseGuard === ""
        ? []
        : [baseGuard ?? "the base-change check did not run"]),
    ],
    lastChecks: () =>
      MERGEABLE_STATES.has(pull.mergeStateStatus)
        ? askHook(pull, files, repo, find)
        : `GitHub reports merge state ${clean(pull.mergeStateStatus)} (a required check or rule is not met)`,
    owner: paths.owner,
    problems,
    waiting,
  });
  return {
    also: kind === "OWNER-MERGE" ? [...problems, ...waiting].map(oneLine) : [],
    base: clean(pull.baseRefName),
    checks,
    comments: summariseComments(comments, head),
    draft: pull.isDraft === true,
    exitCode: VERDICT_EXIT[kind],
    head,
    mergeState: clean(pull.mergeStateStatus),
    number: pull.number,
    paths: {
      known: files !== null && hookError === "" && Boolean(ownersOf),
      owner: paths.owner,
      safety: paths.safety,
    },
    repo,
    review: { ...review, neededFor: needed },
    risk,
    state: clean(pull.state),
    title: clean(pull.title),
    verdict: oneLine(reason ? `${kind}: ${reason}` : kind),
    verdictKind: kind,
  };
}

const row = (label, text) => `${`${label}:`.padEnd(LABEL_WIDTH)}${text}`;
const more = (text) => `${" ".repeat(LABEL_WIDTH)}${text}`;

function checkLines(checks) {
  const counts = BUCKETS.filter((bucket) => checks.counts[bucket] > 0).map(
    (bucket) => `${checks.counts[bucket]} ${bucket}`
  );
  const lines = [
    row(
      "Checks",
      checks.total === 0
        ? "none reported"
        : `${counts.join(", ")} (${checks.total} total)`
    ),
  ];
  if (checks.failing.length > 0)
    lines.push(more(`failing: ${shown(checks.failing).join(", ")}`));
  if (checks.pending.length > 0)
    lines.push(more(`pending: ${shown(checks.pending).join(", ")}`));
  if (checks.stale.length > 0)
    lines.push(
      more(
        `stale: ${shown(checks.stale).join(", ")} (not required, pending over ${STALE_MINUTES} min; ignored)`
      )
    );
  return lines;
}

function reviewLines(review) {
  const need =
    review.neededFor.length > 0
      ? `needed (${review.neededFor.join(", ")})`
      : "not needed";
  let found = "no line in the body";
  if (review.present) found = `line names the head (${review.reviewer})`;
  else if (review.staleHeads.length > 0)
    found = `line is STALE, names ${review.staleHeads.join(", ")}`;
  else if (review.lines > 0) found = "line present but not valid for the head";
  const lines = [row("Review", `${need}; ${found}`)];
  if (review.line) lines.push(more(review.line));
  return lines;
}

function commentLines(comments) {
  const extra = [
    comments.replies > 0 ? `${comments.replies} replies` : "",
    comments.earlier > 0 ? `${comments.earlier} on earlier heads` : "",
  ].filter(Boolean);
  const lines = [
    row(
      "Comments",
      `${comments.onHead} inline on this head${extra.length > 0 ? ` (${extra.join(", ")})` : ""}`
    ),
    ...comments.lines.map((line) => more(`- ${line}`)),
  ];
  if (comments.onHead > comments.lines.length)
    lines.push(more(`and ${comments.onHead - comments.lines.length} more`));
  return lines;
}

function pathLines(paths) {
  if (!paths.known)
    return [row("Paths", "unknown (file list or policy unavailable)")];
  if (paths.owner.length + paths.safety.length === 0)
    return [row("Paths", "no owner-merge or agent-rules paths")];
  const lines = [];
  if (paths.owner.length > 0)
    lines.push(
      `owner-merge: ${shown(
        paths.owner.map((path) => clean(path, PATH_LIMIT)),
        PATHS_SHOWN
      ).join(", ")}`
    );
  if (paths.safety.length > 0)
    lines.push(
      `agent rules (need the review line): ${shown(
        paths.safety.map((path) => clean(path, PATH_LIMIT)),
        PATHS_SHOWN
      ).join(", ")}`
    );
  return [row("Paths", lines[0]), ...lines.slice(1).map(more)];
}

/** The report as text; the last line is the verdict (run adds the gate). */
export function render(report) {
  return [
    `land PR #${report.number} (${report.repo})`,
    row("Title", report.title),
    row("Base", clean(report.base)),
    row("Head", clean(report.head)),
    row(
      "State",
      `${clean(report.state)}${report.draft ? " (draft)" : ""}, merge state ${clean(report.mergeState)}`
    ),
    row("Risk", report.risk.summary),
    ...checkLines(report.checks),
    ...reviewLines(report.review),
    ...commentLines(report.comments),
    ...pathLines(report.paths),
    ...(report.queue ? [row("Queue", report.queue)] : []),
    ...(report.also.length > 0 ? [row("Also", report.also.join("; "))] : []),
    report.verdict,
  ]
    .map(oneLine)
    .join("\n");
}

const GATE_PASSING = new Set(["PASS", "SKIP"]);
const GATE_SUMMARY_LIMIT = 200;

/**
 * Reads a review-gate outcome (the object `review-gate.mjs --json` prints):
 * the gate's own verdict decides. Nothing here parses failure text.
 */
export function judgeGate(outcome, report) {
  const failures = (outcome.results ?? [])
    .filter((entry) => !GATE_PASSING.has(entry.status))
    .map(
      (entry) =>
        `${clean(entry.name)}: ${clean(entry.summary, GATE_SUMMARY_LIMIT)}`
    );
  const sameHead =
    String(outcome.head ?? "").toLowerCase() === report.head.toLowerCase();
  if (!sameHead) failures.push("the gate did not read this head");
  const verdict = outcome.verdict;
  if (verdict !== "merge-ok" && failures.length === 0)
    failures.push(`the gate said ${clean(verdict)} without naming a failure`);
  const pass =
    verdict === "merge-ok" &&
    sameHead &&
    outcome.exitCode === 0 &&
    failures.length === 0;
  if (!pass && failures.length === 0)
    failures.push("the gate exit code and verdict disagree");
  const waitingOnly = !pass && sameHead && verdict === "wait";
  const line = `${pass ? "Gate: PASS" : `Gate: ${waitingOnly ? "WAIT" : "FAIL"}`} (review-gate exit ${clean(outcome.exitCode)})${pass ? "" : `: ${failures.join("; ")}`}`;
  return {
    exitCode: waitingOnly ? EXIT.WAIT : EXIT.BLOCKED,
    failures: pass ? [] : failures,
    line: oneLine(line),
    pass,
  };
}

const GATE_NOT_RUN = {
  failures: [],
  line: "Gate: not run (run review-gate before merging)",
  pass: false,
  ran: false,
};

function defaultGate(number, head) {
  return runGate(number, { expectedSha: head });
}

/** Runs the gate; a gate that cannot run or throws is a failure. */
function gateFor(report, gate) {
  const failed = (why) => ({
    exitCode: EXIT.BLOCKED,
    failures: [why],
    line: oneLine(`Gate: FAIL: ${why}`),
    pass: false,
    ran: true,
  });
  if (report.repo.toLowerCase() !== DEFAULT_REPO.toLowerCase())
    return failed(`review-gate only reads ${DEFAULT_REPO}`);
  if (!FULL_SHA.test(report.head ?? ""))
    return failed("there is no full head sha to pin the gate to");
  try {
    return {
      ...judgeGate(gate(report.number, report.head), report),
      ran: true,
    };
  } catch (error) {
    return failed(
      `review-gate could not run (${clean(error instanceof Error ? error.message : error)})`
    );
  }
}

/**
 * Required checks by name on this head: the union of GitHub's live rule and
 * this checkout's snapshot; a problem line when either cannot be read.
 */
function readRequired(gh, target, head) {
  const local = requiredCheckNames();
  const live = lookupLiveRequiredChecks(target, (_command, ghArgs) =>
    gh(ghArgs)
  );
  if (live === null)
    return {
      problem: "the required checks could not be read from GitHub",
      unreadable: true,
    };
  const checks = lookupHeadChecks(target, head, (_command, ghArgs) =>
    gh(ghArgs)
  );
  const required = local === null ? null : [...new Set([...local, ...live])];
  return {
    checks,
    problem: findUnfinishedRequiredCheck(required, checks),
    required,
  };
}

/** The newest start time (ms) among the required check runs. */
function newestRequiredStart(required, checks) {
  let newest = 0;
  for (const check of checks ?? [])
    if (required?.includes(check.name))
      newest = Math.max(newest, Date.parse(check.started_at) || 0);
  return newest;
}

/**
 * Waits until the required checks on the head have all passed and nothing a
 * body edit re-triggered is still to come; null when settled, else the
 * refusing line. attest.mjs edits the PR body just before the merge, which
 * re-runs "Apply risk tier": a merge in the gap would see the old green run
 * while GitHub sees the new pending one, and arm auto-merge. Also refuses (and
 * disarms) a PR that is already armed.
 */
function settleChecks(report, gh, wait) {
  const target = [String(report.number), "--repo", report.repo];
  for (let poll = 0; ; poll++) {
    const view = gh([
      "pr",
      "view",
      ...target,
      "--json",
      "autoMergeRequest,updatedAt",
    ]);
    let pr;
    try {
      pr = JSON.parse(view.stdout);
    } catch {
      pr = null;
    }
    if (view.status !== 0 || pr === null)
      return {
        exitCode: EXIT.BLOCKED,
        line: "REFUSED: could not re-read the PR before merging; nothing was changed",
      };
    if (pr.autoMergeRequest)
      return {
        exitCode: EXIT.BLOCKED,
        line: `REFUSED: the PR is armed for auto-merge (a later push would merge unreviewed); ${disarm(gh, report)}; wait for green checks, run land again`,
      };
    const { checks, problem, required, unreadable } = readRequired(
      gh,
      target,
      report.head
    );
    const unreadableChecks =
      unreadable === true ||
      (problem !== undefined &&
        !(Array.isArray(checks) && Array.isArray(required)));
    const edited =
      poll < SETTLE_GRACE_POLLS &&
      Date.parse(pr.updatedAt) > newestRequiredStart(required, checks);
    const failed = problem !== undefined && FAILED_MARK.test(problem);
    if (problem === undefined && !edited) return null;
    if (unreadableChecks || failed || poll >= SETTLE_MAX_POLLS)
      return {
        exitCode: EXIT.BLOCKED,
        line: `REFUSED: required checks have not passed on ${report.head}: ${clean(problem ?? "a check run started by an edit is still to come")}; nothing was changed`,
      };
    wait(SETTLE_POLL_SECONDS * 1000);
  }
}

/**
 * Merges a READY PR pinned to its head, then confirms it from GitHub. Base
 * and head are read again immediately before the merge command; any change
 * since the report stops it. `lastWord` is asked directly before the command
 * and may give a reason to stop.
 */
export function merge(
  report,
  gh = defaultGh,
  wait = pause,
  { lastWord = () => "", noWait = false } = {}
) {
  const target = [String(report.number), "--repo", report.repo];
  const settled = settleChecks(report, gh, wait);
  if (settled !== null) return settled;
  let now;
  try {
    now = ghJson(
      gh,
      ["pr", "view", ...target, "--json", "state,baseRefName,headRefOid"],
      "gh pr view"
    );
  } catch (error) {
    return {
      exitCode: EXIT.BLOCKED,
      line: `REFUSED: could not re-read the PR before merging (${clean(error.message)}); nothing was changed`,
    };
  }
  if (
    now.state !== "OPEN" ||
    now.baseRefName !== BASE ||
    now.headRefOid !== report.head
  )
    return {
      exitCode: EXIT.BLOCKED,
      line: `REFUSED: the PR changed after it was read (now ${clean(now.state)}, base ${clean(now.baseRefName)}, head ${clean(now.headRefOid)}); nothing was changed, run land again`,
    };
  // `gh pr checks` omits a required check that has not started, and with a
  // merge queue a merge before the checks pass arms auto-merge: read the
  // required checks by name on this head, as the merge hook does.
  // The same read again, immediately before the merge command.
  const { problem: unfinished } = readRequired(gh, target, report.head);
  if (unfinished !== undefined)
    return {
      exitCode: EXIT.BLOCKED,
      line: `REFUSED: required checks have not passed on ${report.head}: ${clean(unfinished)}; nothing was changed`,
    };
  const stop = lastWord();
  if (stop)
    return {
      exitCode: EXIT.BLOCKED,
      line: `REFUSED: ${clean(stop)}; nothing was changed`,
    };
  // Its reads take time: a check that started again meanwhile would make GitHub
  // arm auto-merge instead of queueing.
  const { problem: restarted } = readRequired(gh, target, report.head);
  if (restarted !== undefined)
    return {
      exitCode: EXIT.BLOCKED,
      line: `REFUSED: required checks have not passed on ${report.head}: ${clean(restarted)}; nothing was changed`,
    };
  const [, ...args] = mergeArgs(report.number, report.repo, report.head);
  const result = gh(args);
  if (result.status !== 0)
    return {
      exitCode: EXIT.MERGE_UNCONFIRMED,
      line: `MERGE FAILED: ${firstLine(result.stderr) || "gh pr merge exited non-zero"}`,
    };
  return confirmMerged(report, gh, wait, noWait);
}

/**
 * {queued, armed} from GitHub; null when it cannot be read (an API error is
 * unknown, never "not queued"). `armed` is auto-merge requested while the PR
 * is not in the queue: with a required queue, `gh pr merge` arms auto-merge
 * when checks are not green yet, and a later push would then merge unreviewed.
 */
function queueState(gh, report) {
  const result = gh([
    "api",
    "graphql",
    "-f",
    "query=query($u:URI!){resource(url:$u){... on PullRequest{isInMergeQueue autoMergeRequest{enabledAt}}}}",
    "-f",
    `u=https://github.com/${report.repo}/pull/${report.number}`,
  ]);
  if (result.status !== 0) return null;
  try {
    const pull = JSON.parse(result.stdout)?.data?.resource;
    if (!pull) return null;
    const queued = Boolean(pull.isInMergeQueue);
    return { queued, armed: !queued && Boolean(pull.autoMergeRequest) };
  } catch {
    return null;
  }
}

/**
 * Turns auto-merge off, then re-reads it: the words to append to a refusal
 * line. Never trusts the command's exit status alone.
 */
function disarm(gh, report) {
  const target = [String(report.number), "--repo", report.repo];
  gh(["pr", "merge", ...target, "--disable-auto"]);
  const stuck = "auto-merge may STILL be armed; disable it by hand now";
  const result = gh(["pr", "view", ...target, "--json", "autoMergeRequest"]);
  if (result.status !== 0) return `${stuck} (could not re-read the PR)`;
  try {
    return JSON.parse(result.stdout).autoMergeRequest
      ? "auto-merge is STILL armed; disable it by hand now"
      : "auto-merge was disabled";
  } catch {
    return `${stuck} (could not re-read the PR)`;
  }
}

/** Disarms auto-merge; a PR that is still queued must be removed by hand. */
function disarmedNote(gh, report) {
  const note = disarm(gh, report);
  const state = queueState(gh, report);
  if (state === null)
    return `${note}; the merge queue could not be read, check by hand whether the PR is still queued and remove it if so`;
  return state.queued
    ? `${note}; the PR is still queued, remove it from the merge queue by hand now`
    : note;
}

function armedLine(note) {
  return `REFUSED: the PR is armed for auto-merge but not in the merge queue (a later push would merge unreviewed); ${note}; wait for green checks, run land again`;
}

function unreadableLine(note) {
  return `NOT MERGED: GitHub could not say whether the PR is queued after the merge command, so it may be armed for auto-merge instead (a later push would merge unreviewed); ${note}; run land again`;
}

/** Updates what the polls have seen; returns a final outcome when the PR must stop waiting. */
function trackQueue(state, gh, report, seen) {
  if (state?.armed) {
    if (++seen.armed > QUEUE_GRACE_POLLS)
      return {
        exitCode: EXIT.MERGE_UNCONFIRMED,
        line: `NOT MERGED: ${armedLine(disarm(gh, report)).replace("REFUSED: ", "")}`,
      };
    return null;
  }
  if (state === null) {
    // Unreadable after the merge command: it may be armed, not queued. Never
    // leave that to chance: disarm and report NOT MERGED.
    if (++seen.unknown > QUEUE_GRACE_POLLS)
      return {
        exitCode: EXIT.MERGE_UNCONFIRMED,
        line: unreadableLine(disarm(gh, report)),
      };
    return null;
  }
  if (state.queued) {
    seen.queued = true;
    seen.missing = 0;
    seen.armed = 0;
    seen.unknown = 0;
    return seen.noWait
      ? {
          exitCode: EXIT.WAIT,
          line: "QUEUED: the PR is in the merge queue; the queue merges it when its checks pass",
        }
      : null;
  }
  if (++seen.missing > QUEUE_GRACE_POLLS)
    return {
      exitCode: EXIT.MERGE_UNCONFIRMED,
      line: droppedLine(seen.queued),
    };
  return null;
}

function droppedLine(sawQueue) {
  return sawQueue
    ? "NOT MERGED: the PR left the merge queue without merging (the queued checks failed or it was removed); read the queue run, fix, run land again"
    : "NOT MERGED: the PR state is OPEN after the merge command";
}

/**
 * Confirms the merge from GitHub. Where dev has a merge queue the command only
 * enqueues the PR: the PR stays OPEN while the queue tests it together with
 * the PRs ahead of it, so wait (bounded) for MERGED, and report QUEUED when
 * the wait ends with the PR still queued.
 */
function confirmMerged(report, gh, wait, noWait) {
  const target = [String(report.number), "--repo", report.repo];
  const maxPolls = Math.ceil((QUEUE_WAIT_MINUTES * 60) / QUEUE_POLL_SECONDS);
  const seen = { armed: 0, missing: 0, noWait, queued: false, unknown: 0 };
  for (let poll = 0; poll <= maxPolls; poll++) {
    let after;
    try {
      after = ghJson(
        gh,
        ["pr", "view", ...target, "--json", "state,mergedAt,headRefOid"],
        "gh pr view"
      );
    } catch (error) {
      return {
        exitCode: EXIT.MERGE_UNCONFIRMED,
        line: `NOT CONFIRMED: ${clean(error.message)}; check the PR by hand`,
      };
    }
    // What merged, or what the queue is now testing, must be the head that was
    // reviewed and pinned; a push after the merge command is not that head.
    if (after.headRefOid !== report.head) {
      const note =
        after.state === "OPEN" ? disarmedNote(gh, report) : "nothing to disarm";
      return {
        exitCode: EXIT.MERGE_UNCONFIRMED,
        line: `NOT CONFIRMED: the PR head is ${clean(after.headRefOid)} (state ${clean(after.state)}), not the reviewed ${clean(report.head)}; ${note}; check by hand and review the new head`,
      };
    }
    if (after.state === "MERGED")
      return { exitCode: EXIT.READY, line: `MERGED ${clean(after.mergedAt)}` };
    if (after.state !== "OPEN")
      return {
        exitCode: EXIT.MERGE_UNCONFIRMED,
        line: `NOT MERGED: the PR state is ${clean(after.state)} after the merge command`,
      };
    const stop = trackQueue(queueState(gh, report), gh, report, seen);
    if (stop) return stop;
    if (poll < maxPolls)
      wait((seen.queued ? QUEUE_POLL_SECONDS : QUEUE_GRACE_SECONDS) * 1000);
  }
  return {
    exitCode: EXIT.WAIT,
    line: `QUEUED: the PR is still in the merge queue after ${QUEUE_WAIT_MINUTES} min (or GitHub could not say); the queue merges it when its checks pass, check again with: node scripts/agents/land.mjs ${report.number} --head ${report.head}`,
  };
}

/** What --merge does: only a READY PR whose review gate passed is merged. */
function mergeOutcome(report, gateResult, gh, wait, how) {
  if (report.verdictKind !== "READY")
    return {
      exitCode: report.exitCode,
      line: "REFUSED: --merge only merges a READY pull request; nothing was changed",
    };
  if (!gateResult.pass)
    return {
      exitCode: gateResult.exitCode,
      line: "REFUSED: the review gate did not pass; fix what it names, or the merge needs a person; nothing was changed",
    };
  return merge(report, gh, wait, how);
}

/** MERGED or QUEUED for a PR that needs no merge command, else null. */
function settledState(pull, options, gh) {
  // --head <sha>: the head that was reviewed. A merged or queued PR whose head
  // is another commit is never reported as landed.
  if (
    options.head !== undefined &&
    (pull.state === "MERGED" || pull.state === "OPEN") &&
    pull.headRefOid !== options.head
  )
    return {
      exitCode: EXIT.BLOCKED,
      line: `REFUSED: the PR head is ${clean(pull.headRefOid)}, not the reviewed ${clean(options.head)}; review the current head`,
    };
  if (pull.state === "MERGED")
    return { exitCode: EXIT.READY, line: `MERGED ${clean(pull.mergedAt)}` };
  if (pull.state === "OPEN" && pull.baseRefName === BASE) {
    const target = { number: options.number, repo: options.repo };
    const state = queueState(gh, target);
    // Armed but not queued: never merge over it. Only --merge disarms; a
    // read-only run leaves an owner's merge-when-ready alone.
    if (state?.armed)
      return {
        exitCode: EXIT.BLOCKED,
        line: options.merge
          ? armedLine(disarm(gh, target))
          : "ARMED: the PR is armed for auto-merge but not in the merge queue (a later push would merge unreviewed); nothing was changed. Run with --merge to disarm, or disarm by hand: gh pr merge <pr> --disable-auto",
      };
    const queued = state === null ? null : state.queued;
    if (queued === true)
      return {
        exitCode: EXIT.WAIT,
        line: `QUEUED: the PR is in the merge queue; nothing was changed. The queue merges it when its checks pass; check again with: node scripts/agents/land.mjs ${options.number} --head ${options.head ?? "<reviewed sha>"}`,
      };
    // --merge must not guess: an unreadable queue state could re-issue the merge.
    if (queued === null && options.merge)
      return {
        exitCode: EXIT.WAIT,
        line: `QUEUED-UNKNOWN: GitHub could not say whether the PR is queued; nothing was changed. Check again with: node scripts/agents/land.mjs ${options.number} --head ${options.head ?? "<reviewed sha>"}`,
      };
  }
  return null;
}

const defaultMergeCheck = (report, options) =>
  mergeResultProblem({ head: report.head, number: options.number });

/** Turns a READY report into BLOCKED with the reason; the merge then refuses. */
function blockReport(report, text) {
  report.verdictKind = "BLOCKED";
  report.exitCode = EXIT.BLOCKED;
  report.verdict = oneLine(text);
}

/**
 * Two reads on top of the verdict, both before any merge command: was the PR
 * thrown out of the merge queue (EJECTED, #4361), and would the merge result
 * with dev be broken (two Alembic heads, stale generated files). The first
 * is shown on every open PR; the second runs only for a PR that is READY.
 */
function queueChecks(report, options, gh, { ejection, mergeCheck }) {
  if (report.state !== "OPEN" || report.base !== BASE) return;
  const ejected = ejection(gh, options.repo, options.number);
  // Perhaps a person took it out: nobody queues it again on a guess.
  if (ejected?.unread) {
    if (report.verdictKind === "READY")
      blockReport(
        report,
        "BLOCKED: GitHub did not say whether this PR was removed from the merge queue; run land again"
      );
  } else if (ejected) {
    const text = describeEjection(ejected);
    report.queue = `EJECTED: ${text}`;
    if (ejected.retry)
      report.queue = `RETRY: ${text}; only another service or a time limit broke it, so this head may be queued once more`;
    else if (report.verdictKind === "READY")
      blockReport(
        report,
        `EJECTED: ${text}; read the run, fix, push, run land again`
      );
    else report.also = [...report.also, `EJECTED: ${text}`];
  }
  if (report.verdictKind !== "READY") return;
  const problem = mergeCheck(report, options);
  if (problem) blockReport(report, `BLOCKED: ${problem}`);
}

export function run(
  argv,
  {
    gh = defaultGh,
    ejection = readEjection,
    mergeCheck = defaultMergeCheck,
    log = console.log,
    wait = pause,
    find = findBlockedPattern,
    gate = defaultGate,
    cleanup = cleanupAfterMerge,
    lastWord,
  } = {}
) {
  const options = parseArgs(argv);
  const loaded = loadPull(options.number, options.repo, gh, wait);
  // Already merged, or waiting in the merge queue: say so, and never run the
  // merge command again (the way back from exit 4).
  const settled = settledState(loaded.pull, options, gh);
  if (settled) {
    log(
      options.json
        ? JSON.stringify({ number: options.number, merge: settled.line })
        : settled.line
    );
    return settled.exitCode;
  }
  const report = evaluate(loaded, {
    find,
    repo: options.repo,
  });
  queueChecks(report, options, gh, { ejection, mergeCheck });
  const ready = report.verdictKind === "READY";
  const gateResult =
    options.gate || (options.merge && ready)
      ? gateFor(report, gate)
      : GATE_NOT_RUN;
  const outcome = options.merge
    ? mergeOutcome(report, gateResult, gh, wait, {
        lastWord,
        noWait: options.noWait,
      })
    : null;
  // Tidy the merged PR's local worktree; a failure here never changes the exit.
  let cleanupLine = null;
  if (outcome?.line.startsWith("MERGED ")) {
    try {
      cleanupLine = cleanup(options.number, { repo: options.repo });
    } catch (error) {
      cleanupLine = `worktree cleanup: kept, ${clean(error.message)}`;
    }
  }
  if (options.json)
    log(
      JSON.stringify(
        {
          ...report,
          gate: {
            failures: gateResult.failures,
            pass: gateResult.pass,
            ran: gateResult.ran,
          },
          merge: outcome?.line ?? null,
          cleanup: cleanupLine,
        },
        null,
        2
      )
    );
  else
    log(
      [
        render(report),
        gateResult.line,
        ...(outcome ? [outcome.line] : []),
        ...(cleanupLine ? [cleanupLine] : []),
      ].join("\n")
    );
  if (outcome) return outcome.exitCode;
  // A READY verdict whose gate was run and failed is not a clean exit.
  return ready && gateResult.ran && !gateResult.pass
    ? gateResult.exitCode
    : report.exitCode;
}

/** True when this file is the entry point, also when run through a symlink. */
function invokedDirectly() {
  try {
    return (
      realpathSync(process.argv[1] ?? "") ===
      realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (error) {
    console.error(`land: ${error instanceof Error ? error.message : error}`);
    console.error(
      "Usage: node scripts/agents/land.mjs <pr> [--gate] [--merge [--no-wait]] [--json] [--head <sha>] [--repo owner/name]"
    );
    process.exitCode = EXIT.USAGE;
  }
}
