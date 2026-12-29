#!/usr/bin/env node
// One merge gate for a PR into dev. CI, the Claude reviewers and
// Codex each leave their result on GitHub; this reads all of them for the PR's
// current head and says, one line per check, whether an agent may merge.
//
//   node scripts/agents/review-gate.mjs <pr-number> [--sha <full head sha>] [--json]
//
// This is the only rule for whether an agent may merge: no prose exception
// overrides it. --json prints {exitCode, head, number, results, verdict} on
// one line (verdict: merge-ok | owner-merge | wait | blocked); land.mjs reads
// that, never the text. The cross-family review is listed but not checked here:
// the lead checks it by hand.
//
// Exit 0: every check passed, merge with --match-head-commit <head>.
// Exit 1: at least one FAIL or WAIT (or the gate could not read GitHub).
// Exit 3: OWNER-MERGE, the PR touches enforcement files; stop. Agent-rules
//         files only need the Security review line for the head (else FAIL).
//         It wins over exit 1; any FAIL lines are still printed for the owner.
// Exit 2: bad arguments.
//
// Read-only: REST endpoints through `gh api` only (no GraphQL, which the
// safety hook blocks for agents, and no writes of any kind). Review records
// count only from repository members (author_association OWNER, MEMBER or
// COLLABORATOR); the formats it parses are in docs/agents/workflow.md →
// Review layers.

import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  findBlockedPattern,
  missingReviewLines,
} from "../../.claude/hooks/block-dangerous-git.mjs";
import { riskTier } from "../guardrails/risk-tier.mjs";
import { newestChecks } from "../lib/newest-checks.mjs";
import { GRENMET_REPO } from "../lib/repo.mjs";
import { requiredContextsFrom } from "../lib/required-contexts.mjs";
import { parseCodeowners } from "./codeowners.mjs";
import {
  AUTOMATIC_REVIEW_HEADING,
  securityReviewsFor,
} from "./review-lines.mjs";

export const REPO = GRENMET_REPO;
export const EXIT_FAIL = 1;
export const EXIT_OWNER_MERGE = 3;
const LINE_END = /\r\n|\r|\n/u;
// Quotes and fences may stand inside a list item. Four spaces make a code block.
const QUOTED = /^(?: {4}| {0,3}\t|\s*(?:[-*+]\s+|\d+[.)]\s+)*>)/u;
const TAG = /<\/?[a-z][^<>]*>/giu;
const COPY_TAG = /<(\/?)(?:pre|blockquote|code|del|s|strike)\b/giu;
const CODE_SPAN = /(`+)(?!`).*?\1/gu;
const FENCE = /^\s*(?:[-*+]\s+|\d+[.)]\s+)*(`{3,}(?!.*`)|~{3,})/u;
const FULL_SHA = /^[0-9a-f]{40}$/iu;
const GATE_CHECKS = ["CI Success", "Build Web Apps"];
const RISK_RANK = { low: 0, standard: 1, high: 2 };
const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const FRESH_HEADING =
  /^\W*(?:fresh-context review|review record|delta review)\b/imu;
const CROSS_HEADING = /^\W*Cross-family review:\W*([A-Za-z][\w.-]*)/imu;
const REVIEWER_LINE = /^\W*Reviewer:\W*([A-Za-z][\w.-]*)/imu;
const ROLE_NAME = /^(?:[a-z][\w.-]*-reviewer|codex|claude)$/iu;
const HEAD_LINE = /^\W*Head:\W*([0-9a-f]{40})\b/imu;
const VERDICT_LINE = /^\W*Verdict:\W*(.*)$/gimu;
// The whole verdict is clean: an optional trailing "(head <40-hex>)" or
// "(<40-hex>)" is the only
// addition allowed, so "no blocking findings, but one major remains" blocks.
const CLEAN_VERDICT =
  /^(?:no blocking findings?|no open findings?|clean|approved?|pass(?:ed|es)?|lgtm)\.?(?:\s*\((?:head\s+)?[0-9a-f]{40}\))?\.?$/iu;
// The Codex GitHub app is not connected yet (#2119); this path stays optional.
const CODEX_APP_LOGIN = "chatgpt-codex-connector[bot]";
// The family must end the line: "Author: codex (default)" is not a declaration.
const AUTHOR_LINE = /^\W*Author:\W*(claude|codex)\W*$/imu;
const CODEX_BRANCH = /^codex\//u;
const SHA_IN_VERDICT = /\b([0-9a-f]{40})\b/iu;
const CO_AUTHOR = /^Co-Authored-By:/imu;
const OWNER_ONLY_MESSAGE = /an enforcement file/u;
const AGENT_RULES_MESSAGE = /without the Security review line/u;
const BOT_LOGIN = /\[bot\]$/u;
const RISK_LABEL = /^risk:(low|standard|high)$/u;
const PR_NUMBER = /^\d+$/u;
const MARKDOWN = /[*_`]/gu;
const PASSING_CONCLUSIONS = new Set(["success", "neutral", "skipped"]);

const isBot = (user) =>
  user?.type === "Bot" || BOT_LOGIN.test(user?.login ?? "");
export const trusted = (record) =>
  TRUSTED.has(record?.author_association) && !isBot(record?.user);
const short = (sha) => (sha ?? "").slice(0, 9);
/** Text without HTML comments, including one left open to the end. */
// A plain scan, not a regex replace: each pass removes the first "<!--" and
// everything to its "-->" (or to the end when unclosed), so pieces left on
// both sides of a removed comment cannot rebuild one that survives.
export function stripComments(text) {
  let rest = text ?? "";
  while (true) {
    const start = rest.indexOf("<!--");
    if (start === -1) return rest;
    const end = rest.indexOf("-->", start + 4);
    if (end === -1) return rest.slice(0, start);
    rest = rest.slice(0, start) + rest.slice(end + 3);
  }
}

/**
 * Splits a comment into what its writer says and what is copied into it: quoted,
 * fenced and indented lines, and HTML blocks for those. GitHub's "Quote reply"
 * copies a whole review, and an objection above or below it must not count as
 * that review. `unclosed`: a fence or block without an end takes the rest, so
 * nobody can tell what the last word is.
 */
export function ownWords(body) {
  const own = [];
  const copied = [];
  // Tells whether a line ends the open fence or block; null outside of one.
  let ends = null;
  for (const line of stripComments(body).split(LINE_END)) {
    if (ends) {
      copied.push(line);
      if (ends(line)) ends = null;
      continue;
    }
    const quoted = QUOTED.test(line);
    ends = quoted ? null : opened(line);
    (quoted || ends || copyTags(line).length > 0 ? copied : own).push(line);
  }
  return {
    // Without its tags, so that a line begins with its first word.
    copied: withoutTags(copied.join("\n")),
    text: own.join("\n"),
    unclosed: ends !== null,
  };
}

/** Removes tags until none is left: taking one out can join two halves of another. */
function withoutTags(text) {
  let rest = text;
  let before;
  do {
    before = rest;
    rest = rest.replace(TAG, "");
  } while (rest !== before);
  return rest;
}

/** The tags in a line: 1 for each that opens, -1 for each that closes. */
const copyTags = (line) =>
  // A tag in a code span is only a word.
  [...line.replace(CODE_SPAN, "").matchAll(COPY_TAG)].map((match) =>
    match[1] ? -1 : 1
  );
const sum = (values) => values.reduce((total, value) => total + value, 0);

/** How the fence or HTML block that `line` opens ends, or null for none. */
function opened(line) {
  const fence = FENCE.exec(line)?.[1];
  if (fence)
    return (next) => {
      const mark = FENCE.exec(next)?.[1];
      return (
        mark?.[0] === fence[0] &&
        mark.length >= fence.length &&
        next.trim() === mark
      );
    };
  let depth = sum(copyTags(line));
  if (depth <= 0) return null;
  return (next) => {
    depth += sum(copyTags(next));
    return depth <= 0;
  };
}

/** A `gh api` reader. Pages are slurped and flattened; nothing is written. */
export function makeApi(exec = execFileSync) {
  return (path, { paginate = false } = {}) => {
    const args = ["api", path, ...(paginate ? ["--paginate", "--slurp"] : [])];
    const text = exec("gh", args, {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const data = JSON.parse(text);
    if (!paginate) return data;
    return data.flatMap((page) =>
      Array.isArray(page) ? page : (page.check_runs ?? [page])
    );
  };
}

/** The base branch's current sha, read once so every policy file comes from it. */
export function resolveBase(api, base, ref) {
  try {
    const sha = api(`${base}/branches/${encodeURIComponent(ref)}`)?.commit?.sha;
    return FULL_SHA.test(sha ?? "") ? sha : null;
  } catch {
    return null;
  }
}

/** Required check names from the rulesets snapshot at the base sha. */
function readRequired(api, base, ref) {
  if (ref === null) return null;
  try {
    const file = api(
      `${base}/contents/infra/github/rulesets.json?ref=${encodeURIComponent(ref)}`
    );
    const text = Buffer.from(file.content ?? "", "base64").toString("utf8");
    return requiredContextsFrom(JSON.parse(text));
  } catch {
    return null;
  }
}

export function readCodeowners(api, base, sha) {
  if (!FULL_SHA.test(sha ?? "")) return null;
  try {
    const file = api(`${base}/contents/.github/CODEOWNERS?ref=${sha}`);
    const bytes = Buffer.from(atob(file.content), "latin1");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return parseCodeowners(text);
  } catch {
    return null;
  }
}

/** Everything the checks need, read once for one PR. */
export function loadPull(number, api) {
  const base = `repos/${REPO}`;
  const pull = api(`${base}/pulls/${number}`);
  const head = pull.head.sha;
  const baseSha = resolveBase(api, base, pull.base.ref);
  const list = (path) =>
    api(`${base}/${path}?per_page=100`, { paginate: true });
  const touched = new Map();
  return {
    checkRuns: list(`commits/${head}/check-runs`),
    commits: list(`pulls/${number}/commits`),
    baseSha,
    ownersOf: readCodeowners(api, base, baseSha),
    /** Paths a commit changed, or null when GitHub can't say. */
    commitFiles(sha) {
      if (!touched.has(sha)) {
        try {
          const commit = api(`${base}/commits/${sha}`);
          touched.set(
            sha,
            new Set(
              (commit.files ?? []).flatMap((file) =>
                [file.filename, file.previous_filename].filter(Boolean)
              )
            )
          );
        } catch {
          touched.set(sha, null);
        }
      }
      return touched.get(sha);
    },
    files: list(`pulls/${number}/files`),
    head,
    issueComments: list(`issues/${number}/comments`),
    number,
    pull,
    required: readRequired(api, base, baseSha),
    reviewComments: list(`pulls/${number}/comments`),
    reviews: list(`pulls/${number}/reviews`),
    statuses: api(`${base}/commits/${head}/status?per_page=100`).statuses ?? [],
  };
}

export function filePaths(files) {
  return [
    ...new Set(
      files.flatMap((file) =>
        [file.filename, file.previous_filename].filter(
          (path) => typeof path === "string" && path.length > 0
        )
      )
    ),
  ];
}

const result = (name, status, summary, details = []) => ({
  details,
  name,
  status,
  summary,
});

// 1. Head: everything below is pinned to this sha.
export function checkHead(data, expectedSha) {
  const { pull, head } = data;
  const where = `${head} (${pull.state}, base ${pull.base.ref})`;
  const problems = [];
  if (pull.base.ref !== "dev") problems.push("agents merge into dev only");
  if (pull.merged_at) problems.push("already merged");
  else if (pull.state !== "open") problems.push("closed without a merge");
  if (pull.draft) problems.push("PR is a draft");
  const headRepo = pull.head.repo?.full_name;
  if (headRepo !== (pull.base.repo?.full_name ?? REPO))
    problems.push(
      `head is in ${headRepo ?? "an unknown repository"} (fork PR)`
    );
  if (expectedSha && expectedSha.toLowerCase() !== head.toLowerCase())
    problems.push(
      `you asked about ${expectedSha}; review and pin the current head`
    );
  if (
    typeof pull.changed_files === "number" &&
    data.files.length !== pull.changed_files
  )
    problems.push(
      `file list incomplete (${data.files.length} of ${pull.changed_files})`
    );
  if (typeof pull.commits === "number" && data.commits.length !== pull.commits)
    problems.push(
      `commit list incomplete (${data.commits.length} of ${pull.commits})`
    );
  if (problems.length > 0) return result("head", "FAIL", where, problems);
  return result("head", "PASS", where);
}

function latestRun(runs) {
  return newestChecks(runs, () => "one")[0];
}

/** "pass" | "fail" | "pending" | "missing" for one required check name. */
export function checkOutcome(name, checkRuns, statuses) {
  const runs = checkRuns.filter((run) => run.name === name);
  if (runs.length > 0) {
    const run = latestRun(runs);
    if (run.status !== "completed") return "pending";
    return PASSING_CONCLUSIONS.has(run.conclusion) ? "pass" : "fail";
  }
  const status = statuses.find((entry) => entry.context === name);
  if (!status) return "missing";
  if (status.state === "success") return "pass";
  return status.state === "pending" ? "pending" : "fail";
}

// 2. CI: the base branch's required checks plus the two gate jobs, on the head.
// Names are matched without the reporting app's identity.
export function checkCi(data, required = data.required) {
  const names = [...new Set([...(required ?? []), ...GATE_CHECKS])].sort();
  const outcomes = names.map((name) => [
    name,
    checkOutcome(name, data.checkRuns, data.statuses),
  ]);
  // Judge only the newest run of each check name (#3522). The REST check runs
  // name no workflow, so same-named checks of two workflows share one key here.
  const newest = newestChecks(data.checkRuns);
  const running = newest.some((run) => run.status !== "completed");
  const waiting = (outcome) =>
    outcome === "pending" || (outcome === "missing" && running);
  const problems = outcomes
    .filter(([, outcome]) => outcome !== "pass")
    .map(([name, outcome]) => `${name}: ${outcome}`);
  const details = [];
  if (required === null)
    details.push(
      "required checks unknown (infra/github/rulesets.json on the base branch unreadable)"
    );
  const otherFailures = newest
    .filter((run) => !names.includes(run.name))
    .filter((run) => run.status === "completed")
    .filter((run) => !PASSING_CONCLUSIONS.has(run.conclusion))
    .map((run) => run.name);
  if (otherFailures.length > 0)
    details.push(
      `INFO non-required checks not green: ${[...new Set(otherFailures)].join(", ")}`
    );
  const notGreen = outcomes.filter(([, outcome]) => outcome !== "pass");
  if (
    required !== null &&
    notGreen.length > 0 &&
    notGreen.every(([, outcome]) => waiting(outcome))
  )
    return result(
      "ci",
      "WAIT",
      `${notGreen.length} required checks still running on ${short(data.head)}; wait, do not fix`,
      [...problems, ...details]
    );
  if (problems.length > 0 || required === null)
    return result(
      "ci",
      "FAIL",
      `${problems.length} of ${names.length} required checks not green on ${short(data.head)}`,
      [...problems, ...details]
    );
  return result(
    "ci",
    "PASS",
    `${names.length} required checks green on ${short(data.head)}`,
    details
  );
}

export function riskLabel(labels) {
  const tiers = labels
    .map((label) => RISK_LABEL.exec(label.name)?.[1])
    .filter(Boolean);
  if (tiers.length === 0) return null;
  return tiers.reduce((top, tier) =>
    RISK_RANK[tier] > RISK_RANK[top] ? tier : top
  );
}

// 3. Risk tier: the label is at least what the paths say.
export function checkRiskTier(data) {
  const computed = riskTier(filePaths(data.files));
  const label = riskLabel(data.pull.labels ?? []);
  const reasons = computed.reasons.slice(0, 5);
  if (label === null)
    return result(
      "risk-tier",
      "FAIL",
      `no risk:* label; the paths say risk:${computed.tier}`,
      reasons
    );
  if (RISK_RANK[label] < RISK_RANK[computed.tier])
    return result(
      "risk-tier",
      "FAIL",
      `label risk:${label} is below the computed risk:${computed.tier}`,
      reasons
    );
  return result(
    "risk-tier",
    "PASS",
    `label risk:${label}, paths say risk:${computed.tier}`
  );
}

const verdictsIn = (text) =>
  [...text.matchAll(VERDICT_LINE)].map((match) =>
    match[1].replace(MARKDOWN, "").trim()
  );
const isObjection = (verdict) => !CLEAN_VERDICT.test(verdict);

/**
 * The last "Verdict:" line in the writer's own words, or null. Also null when it
 * says clean while another verdict in the same body, own or copied, does not.
 */
export function lastVerdict(body) {
  const { copied, text, unclosed } = ownWords(body);
  if (unclosed) return null;
  const verdicts = verdictsIn(text);
  const last = verdicts.at(-1) ?? null;
  if (last === null || isObjection(last)) return last;
  return [...verdicts, ...verdictsIn(copied)].some(isObjection) ? null : last;
}

/** A clean verdict; one that names a sha must name the reviewed head. */
export function cleanVerdict(verdict, head) {
  if (!(typeof verdict === "string" && CLEAN_VERDICT.test(verdict)))
    return false;
  const named = SHA_IN_VERDICT.exec(verdict)?.[1]?.toLowerCase();
  return named === undefined || named === (head ?? "").toLowerCase();
}

const every = (pattern, text) =>
  [...text.matchAll(new RegExp(pattern, "gimu"))].map((match) => match[1]);

/**
 * The records that `text` names, with `verdict`. With more than one reviewer or
 * head nobody can tell which verdict belongs to which, so each reviewer named
 * there gets a record without a verdict. A second heading alone is often only the
 * first sentence of the report.
 */
function namedRecords(text, verdict) {
  const crosses = every(CROSS_HEADING, text).length;
  const fresh = every(FRESH_HEADING, text).length;
  if (crosses + fresh === 0) return [];
  // The format requires its own Reviewer: line; the heading's name alone is
  // not enough for a record to count.
  const names = every(REVIEWER_LINE, text).map((name) =>
    ROLE_NAME.test(name) ? name.toLowerCase() : null
  );
  const heads = new Set(
    every(HEAD_LINE, text).map((head) => head.toLowerCase())
  );
  const kinds = [...(crosses ? ["cross"] : []), ...(fresh ? ["fresh"] : [])];
  const several = names.length > 1 || heads.size > 1 || kinds.length > 1;
  const orNone = (values) => (values.size > 0 ? [...values] : [null]);
  return kinds.flatMap((kind) =>
    orNone(new Set(names)).flatMap((reviewer) =>
      orNone(heads).map((head) => ({
        head,
        kind,
        reviewer,
        verdict: several ? null : verdict,
      }))
    )
  );
}

/**
 * The review records of one comment: { kind: "fresh" | "cross", reviewer, head,
 * verdict }. Formats: docs/agents/workflow.md → Review layers. A copied record
 * never approves, but one with an objection still counts as that objection. The
 * comment of the automatic review is advice and never a record.
 */
export function recordsIn(body) {
  if (
    String(body ?? "")
      .trimStart()
      .startsWith(AUTOMATIC_REVIEW_HEADING)
  )
    return [];
  const { copied, text } = ownWords(body);
  const own = namedRecords(text, lastVerdict(body));
  const objection = verdictsIn(copied).find(isObjection);
  if (objection === undefined) return own;
  const known = new Set(own.map(({ head, reviewer }) => `${head} ${reviewer}`));
  return [
    ...own,
    ...namedRecords(copied, objection).filter(
      ({ head, reviewer }) => !known.has(`${head} ${reviewer}`)
    ),
  ];
}

/** The first record of a comment, or null when it is not a review record. */
export function parseRecord(body) {
  return recordsIn(body)[0] ?? null;
}

/**
 * When an entry counts as said. An edit can turn old words into an objection, so
 * those move to the edit; an edited approval keeps its first place.
 */
export function saidAt(entry) {
  const first = entry.created_at ?? entry.submitted_at ?? "";
  const records = recordsIn(entry.body);
  const approves =
    records.length > 0 &&
    records.every((record) => cleanVerdict(record.verdict, record.head));
  return approves ? first : (entry.updated_at ?? first);
}

/** Member-written comments and review bodies, oldest first. */
function memberRecords(data) {
  return [...data.issueComments, ...data.reviews]
    .filter(trusted)
    .map((entry) => ({ ...entry, at: saidAt(entry) }))
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

/** The latest record of `kind` for the head, one per reviewer. */
function latestPerReviewer(data, kind) {
  const latest = new Map();
  const head = data.head.toLowerCase();
  for (const { body, html_url: url } of memberRecords(data))
    for (const record of recordsIn(body))
      if (record.kind === kind && record.reviewer && record.head === head)
        latest.set(record.reviewer, { ...record, url });
  return [...latest.values()];
}

/** Reviewers with a fresh-context record for the head, whatever it says. */
export function reviewersFor(data) {
  return latestPerReviewer(data, "fresh").map((record) => record.reviewer);
}

/** Reviewers whose latest fresh-context record for the head is clean. */
export function cleanReviewers(data) {
  return latestPerReviewer(data, "fresh")
    .filter((record) => cleanVerdict(record.verdict, record.head))
    .map((record) => record.reviewer);
}

function judge(name, records, missing) {
  if (records.length === 0) return result(name, "FAIL", missing);
  const blocking = records.filter(
    (record) => !cleanVerdict(record.verdict, record.head)
  );
  const lines = records.map((record) =>
    `${record.reviewer}: Verdict: ${record.verdict ?? "(none)"} ${record.url ?? ""}`.trim()
  );
  if (blocking.length > 0)
    return result(
      name,
      "FAIL",
      `${blocking.length} reviewer(s) without a clean verdict for the head`,
      lines
    );
  return result(
    name,
    "PASS",
    `clean: ${records.map((record) => record.reviewer).join(", ")}`,
    lines
  );
}

const DECISIONS = new Set(["APPROVED", "CHANGES_REQUESTED", "DISMISSED"]);

/** Members whose latest GitHub review decision still requests changes. */
export function changesRequested(data) {
  const latest = new Map();
  for (const review of [...data.reviews]
    .filter((entry) => trusted(entry) && DECISIONS.has(entry.state))
    .sort((a, b) =>
      String(a.submitted_at).localeCompare(String(b.submitted_at))
    ))
    latest.set(review.user.login, review);
  return [...latest.values()]
    .filter((review) => review.state === "CHANGES_REQUESTED")
    .map((review) => review.user.login);
}

// 4. Fresh-context review: the latest record per reviewer for the head is
// clean, and no member's GitHub review still requests changes.
export function checkFreshReview(data) {
  const verdict = judge(
    "fresh-review",
    latestPerReviewer(data, "fresh"),
    `no member's review record has "Reviewer:", "Head: ${data.head}" and "Verdict:" lines`
  );
  const requesting = changesRequested(data);
  if (requesting.length === 0) return verdict;
  return result(
    "fresh-review",
    "FAIL",
    `changes requested by ${requesting.join(", ")}`,
    [
      ...(verdict.status === "FAIL" ? [verdict.summary] : []),
      ...verdict.details,
    ]
  );
}

/**
 * The Codex app's newest review on the head, as a record. Only an objection
 * counts: its approval alone is not the opposing review.
 */
function appRecords(data) {
  return data.reviews
    .filter(
      (review) =>
        review.user?.type === "Bot" &&
        review.user.login === CODEX_APP_LOGIN &&
        review.commit_id === data.head
    )
    .sort((a, b) =>
      String(a.submitted_at).localeCompare(String(b.submitted_at))
    )
    .map((review) => ({
      head: review.commit_id,
      reviewer: review.user.login,
      url: review.html_url,
      verdict: appVerdict(review),
    }))
    .slice(-1)
    .filter((record) => !cleanVerdict(record.verdict, record.head));
}

/** A requested change always blocks, whatever the review body says. */
function appVerdict(review) {
  if (review.state === "CHANGES_REQUESTED") return "changes requested";
  if (review.state === "APPROVED") return "approved";
  return lastVerdict(review.body);
}

/** "claude" | "codex" | null: the model family that wrote the PR. */
export function authorFamily(pull) {
  const line = AUTHOR_LINE.exec(stripComments(pull.body));
  if (line) return line[1].toLowerCase();
  return CODEX_BRANCH.test(pull.head?.ref ?? "") ? "codex" : null;
}

// Claude reviewers are the role briefs in .claude/agents that review, plus
// "claude" itself. Any other name has no known family and never counts as a
// cross-family review.
const CLAUDE_REVIEWERS = new Set([
  "claude",
  "code-reviewer",
  "security-reviewer",
]);

/** "claude" | "codex" | null: the family a reviewer name belongs to. */
export function reviewerFamily(reviewer) {
  const name = (reviewer ?? "").toLowerCase();
  if (name === "codex" || name === CODEX_APP_LOGIN) return "codex";
  return CLAUDE_REVIEWERS.has(name) ? "claude" : null;
}

/**
 * The hook's line check proves the format and head; risk:high also needs the
 * named reviewer to be the security reviewer (AGENTS.md), not any reviewer.
 * Returns the missing line, or undefined when one names security-reviewer.
 */
export function securityReviewerMissing(body, head) {
  if (
    securityReviewsFor(body, head).some(
      ({ reviewer }) => reviewer.toLowerCase() === "security-reviewer"
    )
  )
    return;
  return `Security review: no open findings (security-reviewer, ${head})`;
}

// 5. risk:high: the Security review line names the head and the security
// reviewer. The cross-family review is listed as INFO and not checked here:
// the lead checks it by hand (docs/agents/workflow.md, Review layers).
export function checkHighRisk(data) {
  if (riskLabel(data.pull.labels ?? []) !== "high")
    return result("high-risk", "SKIP", "not risk:high");
  const body = stripComments(data.pull.body);
  const missing = missingReviewLines(body, data.head);
  const security =
    missing.find((line) => line.startsWith("Security review")) ??
    securityReviewerMissing(body, data.head);
  const author = authorFamily(data.pull);
  const records = [...latestPerReviewer(data, "cross"), ...appRecords(data)];
  const crossFamily = records.filter((record) => {
    const family = reviewerFamily(record.reviewer);
    return author !== null && family !== null && family !== author;
  });
  const byHand = "not checked here; the lead checks it by hand";
  let crossNote = `INFO cross-family review has findings; ${byHand}`;
  if (crossFamily.length === 0)
    crossNote = `INFO no cross-family review; ${byHand}`;
  else if (
    crossFamily.every((record) => cleanVerdict(record.verdict, record.head))
  )
    crossNote = `INFO cross-family review came back clean; ${byHand}`;
  const details = [crossNote];
  if (security)
    return result(
      "high-risk",
      "FAIL",
      "risk:high needs the Security review line",
      [`PR body lacks, alone on its line: ${security}`, ...details]
    );
  return result(
    "high-risk",
    "PASS",
    "Security review line names the head",
    details
  );
}

function firstLine(body) {
  return (
    (body ?? "")
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.length > 0 && !line.startsWith("<!--")) ?? ""
  ).slice(0, 140);
}

// 7. Commits: no co-author trailers (owner rule).
export function checkCommits(data) {
  const offenders = data.commits
    .filter((commit) => CO_AUTHOR.test(commit.commit?.message ?? ""))
    .map(
      (commit) => `${short(commit.sha)} ${firstLine(commit.commit.message)}`
    );
  if (offenders.length > 0)
    return result(
      "commits",
      "FAIL",
      `${offenders.length} commit(s) carry a Co-Authored-By trailer`,
      offenders
    );
  return result(
    "commits",
    "PASS",
    `${data.commits.length} commits, no co-author trailer`
  );
}

/**
 * Base CODEOWNERS can reserve paths beyond the safety hook's list.
 * "owner" | "agent-rules" | "ordinary", or the hook's own message.
 */
export function classifyPath(
  path,
  head,
  find = findBlockedPattern,
  ownersOf = null
) {
  if (ownersOf?.(path).length) return "owner";
  const message = find(
    `gh pr merge 1 --repo ${REPO} --merge --match-head-commit ${head}`,
    {
      lookupBase: () => "dev",
      lookupBody: () => "",
      lookupFiles: () => [path],
      lookupHead: () => head,
      // Only the path is classified here, not the state of the checks.
      required: [],
    }
  );
  if (message === undefined) return "ordinary";
  if (OWNER_ONLY_MESSAGE.test(String(message))) return "owner";
  if (AGENT_RULES_MESSAGE.test(String(message))) return "agent-rules";
  return String(message);
}

// 8. Enforcement needs the owner. Agent rules need a security review.
export function checkOwnerPaths(data, find = findBlockedPattern) {
  if (!data.ownersOf)
    return result(
      "owner-paths",
      "FAIL",
      "base .github/CODEOWNERS unreadable or invalid"
    );
  const groups = { "agent-rules": [], other: [], owner: [] };
  for (const path of filePaths(data.files)) {
    const kind = classifyPath(path, data.head, find, data.ownersOf);
    if (kind === "ordinary") continue;
    if (kind in groups) groups[kind].push(path);
    else groups.other.push(`${path}: ${kind}`);
  }
  if (groups.other.length > 0)
    return result(
      "owner-paths",
      "FAIL",
      "the safety hook refused paths for an unexpected reason",
      groups.other
    );
  const owner = groups.owner.map((path) => `enforcement: ${path}`);
  if (owner.length > 0)
    return result(
      "owner-paths",
      "OWNER-MERGE",
      "enforcement files changed; agents stop, the owner merges",
      [
        ...owner,
        ...groups["agent-rules"].map((p) => `agent-rules: ${p}`),
      ].slice(0, 30)
    );
  if (groups["agent-rules"].length > 0) {
    const missing = missingReviewLines(
      stripComments(data.pull.body),
      data.head
    );
    if (missing.length > 0)
      return result(
        "owner-paths",
        "FAIL",
        "agent-rules files changed and the PR body lacks the Security review line for this head",
        [
          `PR body lacks, alone on its line: ${missing.join(" and ")}`,
          ...groups["agent-rules"].map((path) => `agent-rules: ${path}`),
        ].slice(0, 30)
      );
    return result(
      "owner-paths",
      "PASS",
      "agent-rules files changed; the Security review line names this head, no owner needed",
      groups["agent-rules"].map((path) => `agent-rules: ${path}`).slice(0, 30)
    );
  }
  return result("owner-paths", "PASS", "no enforcement or agent-rules files");
}

/** "merge-ok" | "owner-merge" | "wait" | "blocked": the one machine verdict. */
export function verdictFor(results) {
  if (results.some((entry) => entry.status === "OWNER-MERGE"))
    return "owner-merge";
  if (results.some((entry) => entry.status === "FAIL")) return "blocked";
  return results.some((entry) => entry.status === "WAIT") ? "wait" : "merge-ok";
}

const EXIT_FOR_VERDICT = {
  blocked: EXIT_FAIL,
  "merge-ok": 0,
  "owner-merge": EXIT_OWNER_MERGE,
  wait: EXIT_FAIL,
};

function outcomeOf(head, results) {
  const verdict = verdictFor(results);
  return { exitCode: EXIT_FOR_VERDICT[verdict], head, results, verdict };
}

export function runGate(number, { api, expectedSha, required, find } = {}) {
  let data;
  try {
    data = loadPull(number, api ?? makeApi());
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const report = [
      result(
        "load",
        "FAIL",
        `could not read PR #${number}: ${message.split("\n")[0]}`
      ),
    ];
    return outcomeOf(undefined, report);
  }
  const checks = [
    () => checkHead(data, expectedSha),
    () => checkCi(data, required === undefined ? data.required : required),
    () => checkRiskTier(data),
    () => checkFreshReview(data),
    () => checkHighRisk(data),
    () => checkCommits(data),
    () => checkOwnerPaths(data, find),
  ];
  const results = checks.map((check, index) => {
    try {
      return check();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return result(
        `check-${index + 1}`,
        "FAIL",
        `could not check: ${message}`
      );
    }
  });
  return outcomeOf(data.head, results);
}

function verdictLine(number, { head, verdict }) {
  if (verdict === "merge-ok")
    return `MERGE OK: gh pr merge ${number} --repo ${REPO} --merge --match-head-commit ${head}`;
  if (verdict === "owner-merge")
    return "OWNER-MERGE: do not merge; tell the owner";
  if (verdict === "wait")
    return "WAIT: CI is still running; wait and run the gate again, do not fix";
  return "BLOCKED: fix or answer every FAIL, then run the gate again";
}

export function render(number, outcome) {
  const { head, results } = outcome;
  const lines = [`review-gate PR #${number}${head ? ` head ${head}` : ""}`];
  for (const entry of results) {
    lines.push(
      `${entry.status.padEnd(11)} ${entry.name.padEnd(13)} ${entry.summary}`
    );
    for (const detail of entry.details)
      lines.push(`${" ".repeat(14)}- ${detail}`);
  }
  lines.push(verdictLine(number, outcome));
  return lines.join("\n");
}

/** The machine-readable result: what `--json` prints and land.mjs reads. */
export function toJson(number, outcome) {
  return JSON.stringify({
    exitCode: outcome.exitCode,
    head: outcome.head ?? null,
    number,
    results: outcome.results,
    verdict: outcome.verdict,
  });
}

export function parseArgs(argv) {
  const usage =
    "Usage: review-gate.mjs <pr-number> [--sha <full head sha>] [--json]";
  const [number, ...rest] = argv;
  if (!PR_NUMBER.test(number ?? "")) throw new Error(usage);
  let expectedSha;
  let json = false;
  for (let index = 0; index < rest.length; index += 1) {
    if (rest[index] === "--json") json = true;
    else if (rest[index] === "--sha") {
      expectedSha = rest[index + 1];
      index += 1;
      if (!FULL_SHA.test(expectedSha ?? ""))
        throw new Error("--sha takes the full 40-character head sha");
    } else throw new Error(usage);
  }
  return { expectedSha, json, number: Number(number) };
}

/**
 * True when this file is the entry point, also when run through a symlink.
 * When that cannot be decided the process exits 2, never a silent 0.
 */
function invokedDirectly() {
  if (process.argv[1] === undefined) {
    console.error(
      "review-gate: no script path in argv; cannot tell how it was run"
    );
    process.exitCode = 2;
    return false;
  }
  try {
    return (
      realpathSync(process.argv[1]) ===
      realpathSync(fileURLToPath(import.meta.url))
    );
  } catch (error) {
    console.error(
      `review-gate: cannot resolve ${process.argv[1]}: ${error instanceof Error ? error.message : error}`
    );
    process.exitCode = 2;
    return false;
  }
}

if (invokedDirectly()) {
  try {
    const { number, expectedSha, json } = parseArgs(process.argv.slice(2));
    const outcome = runGate(number, { expectedSha });
    console.log(json ? toJson(number, outcome) : render(number, outcome));
    process.exitCode = outcome.exitCode;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 2;
  }
}
