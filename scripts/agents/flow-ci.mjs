#!/usr/bin/env node
// CI and review metrics that flow.mjs and delivery.mjs do not cover: first-try
// CI pass rate, merge queue health, Security review coverage, rework, dev push
// failures, open PRs and issues. Read-only GitHub calls through `gh`; every
// calculation is a pure function so tests run on fixtures. Printed together
// with flow and delivery by factory-scorecard.mjs.
//
// Usage: node scripts/agents/flow-ci.mjs [--since YYYY-MM-DD]
//          [--until YYYY-MM-DD] [--repo owner/name] [--format md|json]
// Default window: the last full ISO week (Monday to Sunday, UTC).
// Missing data is reported as "unknown", never as zero.

import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);

export const DEFAULT_REPO = "barrels-grenada/grenmet";
export const REQUIRED_WORKFLOW = "CI";
export const BASE_BRANCH = "dev";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/u;
const SECURITY_REVIEW_RE = /^\s*Security review:\s*no open findings/imu;
const DAY_MS = 86_400_000;

// ---------------------------------------------------------------- pure

function isoDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Last full ISO week (Monday to Sunday UTC) before `now`. */
export function defaultWindow(now = new Date()) {
  const today = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate()
  );
  const sinceMonday = (new Date(today).getUTCDay() + 6) % 7;
  const thisMonday = today - sinceMonday * DAY_MS;
  return {
    since: isoDay(thisMonday - 7 * DAY_MS),
    until: isoDay(thisMonday - DAY_MS),
  };
}

/** Both dates inclusive; returns ISO instants for the API calls. */
export function windowBounds({ since, until }) {
  if (!(DATE_RE.test(since) && DATE_RE.test(until))) {
    throw new Error("--since and --until must be YYYY-MM-DD");
  }
  const start = new Date(`${since}T00:00:00.000Z`);
  const end = new Date(`${until}T23:59:59.999Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    throw new Error("invalid date");
  }
  if (end < start) {
    throw new Error("--until is before --since");
  }
  return { start: start.toISOString(), end: end.toISOString() };
}

export function parseArgs(argv, now = new Date()) {
  const opts = { ...defaultWindow(now), repo: DEFAULT_REPO, format: "md" };
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (value === undefined) {
      throw new Error(`missing value for ${key}`);
    }
    if (key === "--since") {
      opts.since = value;
    } else if (key === "--until") {
      opts.until = value;
    } else if (key === "--repo") {
      opts.repo = value;
    } else if (key === "--format") {
      opts.format = value;
    } else {
      throw new Error(`unknown argument ${key}`);
    }
  }
  if (opts.format !== "md" && opts.format !== "json") {
    throw new Error("--format must be md or json");
  }
  if (!REPO_RE.test(opts.repo)) {
    throw new Error("--repo must look like owner/name");
  }
  windowBounds(opts);
  return opts;
}

const REPO_RE = /^[\w.-]+\/[\w.-]+$/u;
const CONTROL_RE = /[^\x20-\x7e]+/gu;
const TOKEN_PREFIX_RE =
  /(?<![A-Za-z0-9])(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]+/gu;
const BEARER_RE = /(?<![A-Za-z0-9])(?:Bearer|token)\s+\S+/giu;
const SECRET_RE = /(?:TOKEN|SECRET|PASSWORD|KEY)[=:]\S+/giu;
const URL_USER_RE = /\/\/[^/@\s]+@/gu;
const COMMAND_LINE_RE = /^Command failed:[^\n]*\n?/u;
const MAX_ERROR_CHARS = 300;

/** Error text safe to print: no gh command line, no credentials, capped. */
export function cleanError(error) {
  const text = String(error instanceof Error ? error.message : error)
    .replace(COMMAND_LINE_RE, "")
    .replace(TOKEN_PREFIX_RE, "[redacted]")
    .replace(BEARER_RE, "[redacted]")
    .replace(SECRET_RE, "[redacted]")
    .replace(URL_USER_RE, "//[redacted]@")
    .replace(CONTROL_RE, " ")
    .trim();
  return text.slice(0, MAX_ERROR_CHARS) || "unknown error";
}

export function median(values) {
  const nums = (values ?? []).filter((v) => Number.isFinite(v));
  if (nums.length === 0) {
    return null;
  }
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function ratio(part, whole) {
  return whole > 0 ? part / whole : null;
}

/**
 * First completed required run on each PR's first head commit.
 * prs: [{number, firstCommitOid}]
 * runsByOid: {oid: [{name, status, conclusion, createdAt, firstAttemptConclusion?}]}
 * A PR with no completed required run on that commit is "not evaluated".
 */
export function firstTryCi(prs, runsByOid, workflow = REQUIRED_WORKFLOW) {
  if (!(Array.isArray(prs) && runsByOid)) {
    return { evaluated: null, passed: null, rate: null, notEvaluated: null };
  }
  let evaluated = 0;
  let passed = 0;
  for (const pr of prs) {
    const runs = (runsByOid[pr.firstCommitOid] ?? [])
      .filter((r) => r.name === workflow && r.status === "completed")
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    if (runs.length === 0) {
      continue;
    }
    evaluated += 1;
    const first = runs[0];
    if ((first.firstAttemptConclusion ?? first.conclusion) === "success") {
      passed += 1;
    }
  }
  return {
    evaluated,
    passed,
    rate: ratio(passed, evaluated),
    notEvaluated: prs.length - evaluated,
  };
}

/**
 * runs: merge_group workflow runs [{name, conclusion}]
 * removals: [{reason}] RemovedFromMergeQueueEvent items in the window
 */
export function queueHealth(runs, removals, workflow = REQUIRED_WORKFLOW) {
  const out = {
    runsSuccess: null,
    runsFailure: null,
    removed: null,
    removedByReason: null,
  };
  if (Array.isArray(runs)) {
    const own = runs.filter((r) => r.name === workflow);
    out.runsSuccess = own.filter((r) => r.conclusion === "success").length;
    out.runsFailure = own.filter((r) => r.conclusion === "failure").length;
  }
  if (Array.isArray(removals)) {
    // The queue also reports a normal exit ("merged"); that is not a removal.
    const dropped = removals.filter(
      (event) => String(event.reason).toLowerCase() !== "merged"
    );
    out.removed = dropped.length;
    out.removedByReason = {};
    for (const event of dropped) {
      const reason = event.reason ?? "UNKNOWN";
      out.removedByReason[reason] = (out.removedByReason[reason] ?? 0) + 1;
    }
  }
  return out;
}

/** prs: [{body}] */
export function reviewCoverage(prs) {
  if (!Array.isArray(prs)) {
    return { withSecurityReview: null, total: null, coverage: null };
  }
  const withSecurityReview = prs.filter((pr) =>
    SECURITY_REVIEW_RE.test(pr.body ?? "")
  ).length;
  return {
    withSecurityReview,
    total: prs.length,
    coverage: ratio(withSecurityReview, prs.length),
  };
}

/**
 * Rework proxy: PRs with more than one commit dated after being ready.
 * prs: [{createdAt, readyAt?, commitDates: [iso]}]
 */
export function reworkStats(prs) {
  if (!Array.isArray(prs)) {
    return { reworked: null, total: null, rate: null };
  }
  const reworked = prs.filter((pr) => {
    const ready = Date.parse(pr.readyAt ?? pr.createdAt);
    if (Number.isNaN(ready)) {
      return false;
    }
    const after = (pr.commitDates ?? []).filter((d) => Date.parse(d) > ready);
    return after.length > 1;
  }).length;
  return { reworked, total: prs.length, rate: ratio(reworked, prs.length) };
}

/** runs: dev push runs [{name, conclusion}] */
export function devPushFailures(runs, workflow = REQUIRED_WORKFLOW) {
  if (!Array.isArray(runs)) {
    return null;
  }
  return runs.filter((r) => r.name === workflow && r.conclusion === "failure")
    .length;
}

/** created and closed are search totals as of the window end. */
export function openAtEnd(created, closed) {
  if (!(Number.isFinite(created) && Number.isFinite(closed))) {
    return null;
  }
  return Math.max(0, created - closed);
}

export function buildScorecard({ window, data }) {
  const prs = data.mergedPrs ?? null;
  return {
    window,
    merged: Array.isArray(prs) ? prs.length : null,
    ci: firstTryCi(prs, data.runsByOid),
    queue: queueHealth(data.mergeGroupRuns, data.removals),
    review: reviewCoverage(prs),
    rework: reworkStats(prs),
    devPushFailures: devPushFailures(data.devPushRuns),
    openPrs: openAtEnd(data.prsCreated, data.prsClosed),
    openIssues: openAtEnd(data.issuesCreated, data.issuesClosed),
  };
}

// ------------------------------------------------------------ rendering

const UNKNOWN = "unknown";

function num(value, digits = 0) {
  return Number.isFinite(value) ? value.toFixed(digits) : UNKNOWN;
}

function pct(value) {
  return Number.isFinite(value) ? `${(value * 100).toFixed(0)}%` : UNKNOWN;
}

function reasons(map) {
  if (!map) {
    return UNKNOWN;
  }
  const parts = Object.entries(map)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([reason, n]) => `${reason}: ${n}`);
  return parts.length > 0 ? parts.join(", ") : "none";
}

export function renderMarkdown(card) {
  const { window: w } = card;
  const rows = [
    ["PRs merged into dev (sample for the rows below)", num(card.merged)],
    [
      "First-try CI pass rate",
      Number.isFinite(card.ci.rate)
        ? `${pct(card.ci.rate)} (${card.ci.passed}/${card.ci.evaluated}; ${card.ci.notEvaluated} not evaluated)`
        : UNKNOWN,
    ],
    ["Merge queue runs, success", num(card.queue.runsSuccess)],
    ["Merge queue runs, failure", num(card.queue.runsFailure)],
    ["PRs removed from merge queue", num(card.queue.removed)],
    ["Removed by reason", reasons(card.queue.removedByReason)],
    [
      "Security review line (share of merged PRs)",
      Number.isFinite(card.review.coverage)
        ? `${pct(card.review.coverage)} (${card.review.withSecurityReview}/${card.review.total})`
        : UNKNOWN,
    ],
    [
      "Rework (more than one commit after ready)",
      Number.isFinite(card.rework.rate)
        ? `${pct(card.rework.rate)} (${card.rework.reworked}/${card.rework.total})`
        : UNKNOWN,
    ],
    ["Dev CI runs failed on push", num(card.devPushFailures)],
    ["Open PRs at window end", num(card.openPrs)],
    ["Open issues at window end", num(card.openIssues)],
  ];
  const lines = [
    `### CI and review ${w.since}..${w.until}`,
    "",
    "| Measure | Value |",
    "| --- | --- |",
    ...rows.map(([k, v]) => `| ${k} | ${v} |`),
  ];
  return lines.join("\n");
}

export function renderJson(card) {
  return JSON.stringify(card, null, 2);
}

// ------------------------------------------------------------------ gh

async function gh(args) {
  const { stdout } = await run("gh", args, { maxBuffer: 256 * 1024 * 1024 });
  return stdout;
}

async function ghJson(args) {
  return JSON.parse(await gh(args));
}

/** Resolves to the value, or null when the call fails (reported "unknown"). */
async function safe(label, fn) {
  try {
    return await fn();
  } catch (error) {
    process.stderr.write(`warning: ${label} failed: ${cleanError(error)}\n`);
    return null;
  }
}

async function pool(items, size, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await fn(items[index]);
    }
  };
  await Promise.all(Array.from({ length: size }, worker));
  return results;
}

async function graphqlSearch(query, selection) {
  const doc = `query($q: String!, $after: String) {
    search(query: $q, type: ISSUE, first: 25, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { ... on PullRequest { ${selection} } }
    }
  }`;
  const nodes = [];
  let after = null;
  for (let page = 0; page < 40; page += 1) {
    const args = ["api", "graphql", "-f", `query=${doc}`, "-f", `q=${query}`];
    if (after) {
      args.push("-f", `after=${after}`);
    }
    const { data } = await ghJson(args);
    nodes.push(...data.search.nodes.filter(Boolean));
    if (!data.search.pageInfo.hasNextPage) {
      break;
    }
    after = data.search.pageInfo.endCursor;
  }
  return nodes;
}

const MERGED_SELECTION = `number createdAt mergedAt body
  commits(first: 100) { nodes { commit { oid committedDate } } }
  timelineItems(first: 20, itemTypes: [READY_FOR_REVIEW_EVENT]) {
    nodes { ... on ReadyForReviewEvent { createdAt } }
  }`;

function normalizeMerged(node) {
  const commits = node.commits.nodes.map((n) => n.commit);
  const ready = node.timelineItems.nodes
    .map((n) => n.createdAt)
    .sort()
    .at(-1);
  return {
    number: node.number,
    createdAt: node.createdAt,
    mergedAt: node.mergedAt,
    body: node.body,
    readyAt: ready,
    firstCommitOid: commits[0]?.oid,
    commitDates: commits.map((c) => c.committedDate),
  };
}

async function fetchMergedPrs(repo, since, until) {
  const q = `repo:${repo} is:pr is:merged base:${BASE_BRANCH} merged:${since}..${until}`;
  return (await graphqlSearch(q, MERGED_SELECTION)).map(normalizeMerged);
}

async function fetchRemovals(repo, since, bounds) {
  const selection = `timelineItems(first: 50, since: "${bounds.start}", itemTypes: [REMOVED_FROM_MERGE_QUEUE_EVENT]) {
    nodes { ... on RemovedFromMergeQueueEvent { createdAt reason } }
  }`;
  const q = `repo:${repo} is:pr base:${BASE_BRANCH} updated:>=${since}`;
  const nodes = await graphqlSearch(q, selection);
  return nodes
    .flatMap((n) => n.timelineItems.nodes)
    .filter((e) => e.createdAt >= bounds.start && e.createdAt <= bounds.end)
    .map((e) => ({ reason: e.reason == null ? "UNKNOWN" : String(e.reason) }));
}

async function fetchRuns(repo, params) {
  const args = ["api", "--paginate", "-X", "GET", `repos/${repo}/actions/runs`];
  for (const [k, v] of Object.entries(params)) {
    args.push("-f", `${k}=${v}`);
  }
  args.push("-f", "per_page=100", "--jq", ".workflow_runs[]");
  const text = await gh(args);
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const r = JSON.parse(line);
      return {
        id: r.id,
        name: r.name,
        status: r.status,
        conclusion: r.conclusion,
        createdAt: r.created_at,
        attempt: r.run_attempt,
      };
    });
}

async function fetchRunsForCommit(repo, oid) {
  const runs = await fetchRuns(repo, { head_sha: oid, event: "pull_request" });
  return pool(runs, 2, async (r) => {
    if (r.name !== REQUIRED_WORKFLOW || (r.attempt ?? 1) <= 1) {
      return r;
    }
    const first = await safe(`attempt 1 of run ${r.id}`, () =>
      ghJson(["api", `repos/${repo}/actions/runs/${r.id}/attempts/1`])
    );
    return first ? { ...r, firstAttemptConclusion: first.conclusion } : r;
  });
}

async function searchTotal(repo, kind, qualifier) {
  const q = `repo:${repo} is:${kind} ${qualifier}`;
  const out = await gh([
    "api",
    "-X",
    "GET",
    "search/issues",
    "-f",
    `q=${q}`,
    "-f",
    "per_page=1",
    "--jq",
    ".total_count",
  ]);
  return Number(out.trim());
}

export async function collect(opts) {
  const { repo, since, until } = opts;
  const bounds = windowBounds(opts);
  const mergedPrs = await safe("merged PRs", () =>
    fetchMergedPrs(repo, since, until)
  );
  let runsByOid = null;
  if (mergedPrs) {
    const oids = [...new Set(mergedPrs.map((p) => p.firstCommitOid))].filter(
      Boolean
    );
    const lists = await pool(oids, 6, (oid) =>
      safe(`runs for ${oid}`, () => fetchRunsForCommit(repo, oid))
    );
    runsByOid = Object.fromEntries(oids.map((oid, i) => [oid, lists[i] ?? []]));
  }
  const created = `created:<=${until}`;
  const closed = `closed:<=${until}`;
  const [
    mergeGroupRuns,
    removals,
    devPushRuns,
    prsCreated,
    prsClosed,
    issuesCreated,
    issuesClosed,
  ] = await Promise.all([
    safe("merge_group runs", () =>
      fetchRuns(repo, {
        event: "merge_group",
        created: `${bounds.start}..${bounds.end}`,
      })
    ),
    safe("merge queue removals", () => fetchRemovals(repo, since, bounds)),
    safe("dev push runs", () =>
      fetchRuns(repo, {
        event: "push",
        branch: BASE_BRANCH,
        created: `${bounds.start}..${bounds.end}`,
      })
    ),
    safe("PRs created", () => searchTotal(repo, "pr", created)),
    safe("PRs closed", () => searchTotal(repo, "pr", closed)),
    safe("issues created", () => searchTotal(repo, "issue", created)),
    safe("issues closed", () => searchTotal(repo, "issue", closed)),
  ]);
  return {
    mergedPrs,
    runsByOid,
    mergeGroupRuns,
    removals,
    devPushRuns,
    prsCreated,
    prsClosed,
    issuesCreated,
    issuesClosed,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const data = await collect(opts);
  const card = buildScorecard({
    window: { since: opts.since, until: opts.until },
    data,
  });
  process.stdout.write(
    `${opts.format === "json" ? renderJson(card) : renderMarkdown(card)}\n`
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${cleanError(error)}\n`);
    process.exit(1);
  });
}
