#!/usr/bin/env node
// Read-only flow-efficiency report for the daily scrum (owner request, 21 Dec 2026).
// Usage: node scripts/metrics/flow-report.mjs [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--json]
// Days are Grenada days (UTC-4). Uses `gh` and `git` only; writes nothing remote; fetches tags into the local clone.

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO = "barrels-grenada/grenmet";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const GRENADA_OFFSET_HOURS = 4;
const MIN_WORK_SPAN_HOURS = 0.25;
const DEFAULT_DAYS = 7;
const PAGE_LIMIT = 40;
const MAX_WINDOW_DAYS = 31;

const SKIPPED_BRANCH =
  /^(?:dev|staging|main)$|^(?:release|promote)(?:[-_/].*)?$/u;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/u;
const MERGE_SUBJECT = /^Merge pull request #(\d+) from barrels-grenada\/(\S+)/u;

export function median(values) {
  return percentile(values, 50);
}

/** Linear-interpolated percentile (0-100); null for no values. */
export function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (p / 100) * (sorted.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  return sorted[low] + (sorted[high] - sorted[low]) * (rank - low);
}

export function summarise(values) {
  return {
    count: values.length,
    median: median(values),
    p85: percentile(values, 85),
  };
}

/** Window as [start, end) in milliseconds, for Grenada days since..until inclusive. */
export function windowBounds(since, until) {
  const start = Date.parse(`${since}T00:00:00Z`) + GRENADA_OFFSET_HOURS * HOUR;
  const end =
    Date.parse(`${until}T00:00:00Z`) + DAY + GRENADA_OFFSET_HOURS * HOUR;
  return { start, end };
}

export function inWindow(iso, bounds) {
  const t = Date.parse(iso);
  return t >= bounds.start && t < bounds.end;
}

export function isShippableBranch(branch) {
  return !SKIPPED_BRANCH.test(branch);
}

/** Parses `%H<TAB>%cI<TAB>%s` lines into shipped pull requests. */
export function parseMergeLines(text) {
  const shipped = [];
  for (const line of text.split("\n")) {
    const [, mergedAt, subject = ""] = line.split("\t");
    const match = MERGE_SUBJECT.exec(subject);
    if (match && isShippableBranch(match[2]))
      shipped.push({ number: Number(match[1]), branch: match[2], mergedAt });
  }
  return shipped;
}

const hoursBetween = (from, to) => (Date.parse(to) - Date.parse(from)) / HOUR;

/** Hours from first commit (or creation, if earlier) to merge, and last commit to merge. */
export function prTimings(pr) {
  const authored = (pr.commits ?? [])
    .map((c) => c.authoredDate)
    .filter(Boolean);
  const committed = (pr.commits ?? [])
    .map((c) => c.committedDate)
    .filter(Boolean);
  const times = (list) => list.map((d) => Date.parse(d));
  const first = Math.min(Date.parse(pr.createdAt), ...times(authored));
  const lastCommit =
    committed.length > 0 ? Math.max(...times(committed)) : first;
  const firstCommit =
    authored.length > 0 ? Math.min(...times(authored)) : first;
  const merged = Date.parse(pr.mergedAt);
  return {
    startToMergeHours: (merged - first) / HOUR,
    lastCommitToMergeHours: Math.max(0, (merged - lastCommit) / HOUR),
    workSpanHours: Math.max(
      MIN_WORK_SPAN_HOURS,
      Math.max(0, (lastCommit - firstCommit) / HOUR)
    ),
  };
}

export function summarisePulls(pulls, bounds) {
  const seen = new Map();
  for (const pr of pulls)
    if (pr.mergedAt && inWindow(pr.mergedAt, bounds)) seen.set(pr.number, pr);
  const timings = [...seen.values()].map(prTimings);
  return {
    merged: timings.length,
    startToMerge: summarise(timings.map((t) => t.startToMergeHours)),
    lastCommitToMerge: summarise(timings.map((t) => t.lastCommitToMergeHours)),
    workSpan: summarise(timings.map((t) => t.workSpanHours)),
  };
}

/** Waits in hours from each shipped pull request's merge to its release. */
export function releaseWaits(shipped, publishedAt) {
  return shipped.map((pr) =>
    Math.max(0, hoursBetween(pr.mergedAt, publishedAt))
  );
}

export function issueDays(issues, bounds) {
  return issues
    .filter(
      (i) =>
        i.stateReason === "COMPLETED" &&
        i.closedAt &&
        inWindow(i.closedAt, bounds)
    )
    .map((i) => (Date.parse(i.closedAt) - Date.parse(i.createdAt)) / DAY);
}

const grenadaDay = (iso) =>
  new Date(Date.parse(iso) - GRENADA_OFFSET_HOURS * HOUR)
    .toISOString()
    .slice(0, 10);

/**
 * Completed weekdays (Grenada) from since to until, inclusive, with no release
 * published. The current day (`today`) is not complete, so it is never counted.
 */
export function skippedReleaseDays(since, until, publishedDates, today) {
  const released = new Set(publishedDates.map(grenadaDay));
  const skipped = [];
  for (
    let t = Date.parse(`${since}T00:00:00Z`);
    t <= Date.parse(`${until}T00:00:00Z`);
    t += DAY
  ) {
    const day = new Date(t);
    const weekday = day.getUTCDay();
    const iso = day.toISOString().slice(0, 10);
    const complete = today === undefined || iso < today;
    if (complete && weekday !== 0 && weekday !== 6 && !released.has(iso))
      skipped.push(iso);
  }
  return skipped;
}

/** Percentage, or null when a part is missing (including no release, so no
 * release wait). Inputs, in order: median work span in hours, median issue age
 * in days, median merge-to-release wait in hours. */
export function flowEfficiency(
  medianWorkSpanHours,
  medianIssueDays,
  medianWaitHours
) {
  if (
    medianWorkSpanHours === null ||
    medianIssueDays === null ||
    medianWaitHours === null
  )
    return null;
  const elapsed = medianIssueDays * 24 + medianWaitHours;
  if (elapsed <= 0) return null;
  return (Math.max(medianWorkSpanHours, MIN_WORK_SPAN_HOURS) / elapsed) * 100;
}

/** True for YYYY-MM-DD that is a real calendar day (2026-02-31 is not). */
export function isRealDay(text) {
  if (typeof text !== "string" || !ISO_DAY.test(text)) return false;
  const parsed = new Date(`${text}T00:00:00Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === text
  );
}

export function parseArgs(argv, now = new Date()) {
  const args = { json: false, since: undefined, until: undefined };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--json") args.json = true;
    else if (argv[i] === "--since" || argv[i] === "--until") {
      const value = argv[++i];
      if (value === undefined || value.startsWith("--"))
        throw new Error(`${argv[i - 1]} needs a date like YYYY-MM-DD`);
      args[argv[i - 1].slice(2)] = value;
    } else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  const today = grenadaDay(now.toISOString());
  args.until ??= today;
  args.since ??= new Date(
    Date.parse(`${args.until}T00:00:00Z`) - (DEFAULT_DAYS - 1) * DAY
  )
    .toISOString()
    .slice(0, 10);
  for (const d of [args.since, args.until])
    if (!isRealDay(d))
      throw new Error(`Not a real date (use YYYY-MM-DD): ${d}`);
  if (args.since > args.until) throw new Error("--since is after --until");
  const days = (Date.parse(args.until) - Date.parse(args.since)) / DAY + 1;
  if (days > MAX_WINDOW_DAYS)
    throw new Error(
      `The window is ${days} days; the most allowed is ${MAX_WINDOW_DAYS}, to protect the shared GitHub quota.`
    );
  return args;
}

// ---- impure part: gh and git ----

const run = (cmd, args) =>
  execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const MAX_TRIES = 6;
const RETRY_PAUSE_MS = 20_000;

/** gh as JSON; waits and retries when GitHub answers with a rate limit. */
function gh(args) {
  for (let attempt = 1; ; attempt++) {
    try {
      return JSON.parse(run("gh", args));
    } catch (error) {
      const limited = String(error.stderr).toLowerCase().includes("rate limit");
      if (!limited || attempt >= MAX_TRIES) throw error;
      Atomics.wait(
        new Int32Array(new SharedArrayBuffer(4)),
        0,
        0,
        RETRY_PAUSE_MS * attempt
      );
    }
  }
}

function utcDays(since, until) {
  const days = [];
  for (
    let t = Date.parse(`${since}T00:00:00Z`) - DAY;
    t <= Date.parse(`${until}T00:00:00Z`) + DAY;
    t += DAY
  )
    days.push(new Date(t).toISOString().slice(0, 10));
  return days;
}

const stamp = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");

/** Merged pull requests in [start, end), split in halves while a query hits the limit. */
function fetchPullSlice(start, end) {
  const found = gh([
    "pr",
    "list",
    "--repo",
    REPO,
    "--base",
    "dev",
    "--state",
    "merged",
    "--search",
    `merged:${stamp(start)}..${stamp(end - 1000)}`,
    "--limit",
    String(PAGE_LIMIT),
    "--json",
    "number,createdAt,mergedAt,commits",
  ]);
  if (found.length < PAGE_LIMIT) return found;
  if (end - start <= 60_000) {
    console.error(
      `Warning: ${stamp(start)} hit the ${PAGE_LIMIT} pull request limit; counts may be low.`
    );
    return found;
  }
  const mid = start + Math.floor((end - start) / 2000) * 1000;
  return [...fetchPullSlice(start, mid), ...fetchPullSlice(mid, end)];
}

function fetchPulls(since, until) {
  // Small time slices: many PRs with commits exceed the GraphQL node limit.
  const { start, end } = windowBounds(since, until);
  const pulls = [];
  for (let t = start; t < end; t += 6 * HOUR)
    pulls.push(...fetchPullSlice(t, Math.min(t + 6 * HOUR, end)));
  return pulls;
}

function fetchReleases() {
  return gh([
    "release",
    "list",
    "--repo",
    REPO,
    "--limit",
    "100",
    "--json",
    "tagName,publishedAt,isDraft,isPrerelease",
  ])
    .filter((r) => !(r.isDraft || r.isPrerelease))
    .sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt));
}

function fetchTags() {
  try {
    run("git", ["fetch", "--tags", "--quiet", "origin"]);
  } catch (error) {
    throw new Error(
      `Could not fetch release tags from origin (${error.message.split("\n")[0]}). Fetch them and try again.`
    );
  }
}

function shippedIn(previousTag, tag) {
  const range = previousTag ? `${previousTag}..${tag}` : tag;
  return parseMergeLines(
    run("git", ["log", "--merges", "--format=%H%x09%cI%x09%s", range])
  );
}

function fetchIssues(since, until) {
  return gh([
    "issue",
    "list",
    "--repo",
    REPO,
    "--state",
    "closed",
    "--search",
    `closed:${utcDays(since, until)[0]}..${utcDays(since, until).at(-1)}`,
    "--limit",
    "1000",
    "--json",
    "number,createdAt,closedAt,stateReason",
  ]);
}

export function buildReport({
  since,
  until,
  pulls,
  releases,
  shippedByTag,
  issues,
  today,
}) {
  const bounds = windowBounds(since, until);
  const inRange = releases.filter((r) => inWindow(r.publishedAt, bounds));
  const waits = inRange.flatMap((r) =>
    releaseWaits(shippedByTag[r.tagName] ?? [], r.publishedAt)
  );
  const days = issueDays(issues, bounds);
  const prs = summarisePulls(pulls, bounds);
  const issueSummary = summarise(days);
  const waitSummary = summarise(waits);
  return {
    window: { since, until },
    pullRequests: prs,
    releaseWait: {
      releases: inRange.map((r) => r.tagName),
      shippedPullRequests: waits.length,
      ...waitSummary,
    },
    issues: issueSummary,
    flowEfficiencyPercent: flowEfficiency(
      prs.workSpan.median,
      issueSummary.median,
      waitSummary.median
    ),
    skippedReleaseDays: skippedReleaseDays(
      since,
      until,
      inRange.map((r) => r.publishedAt),
      today
    ),
  };
}

export function efficiencyText(r) {
  if (r.flowEfficiencyPercent !== null)
    return `${r.flowEfficiencyPercent.toFixed(1)} percent`;
  if (r.releaseWait.releases.length === 0)
    return "not available (no release in window)";
  return "not available";
}

const num = (v, digits = 1) => (v === null ? "none" : v.toFixed(digits));

export function formatReport(r) {
  const rows = [
    ["Pull requests merged into dev", String(r.pullRequests.merged), "", ""],
    [
      "First commit to merge (hours)",
      "",
      num(r.pullRequests.startToMerge.median),
      num(r.pullRequests.startToMerge.p85),
    ],
    [
      "Last commit to merge (hours)",
      "",
      num(r.pullRequests.lastCommitToMerge.median),
      num(r.pullRequests.lastCommitToMerge.p85),
    ],
    [
      "Merge into dev to production release (hours)",
      String(r.releaseWait.shippedPullRequests),
      num(r.releaseWait.median),
      num(r.releaseWait.p85),
    ],
    [
      "Issue created to closed as completed (days)",
      String(r.issues.count),
      num(r.issues.median),
      num(r.issues.p85),
    ],
  ];
  const header = ["Measure", "Count", "Median", "85th percentile"];
  const all = [header, ...rows];
  const widths = header.map((_, i) =>
    Math.max(...all.map((row) => row[i].length))
  );
  const line = (row) =>
    row
      .map((cell, i) =>
        i === 0 ? cell.padEnd(widths[i]) : cell.padStart(widths[i])
      )
      .join("  ");
  return [
    `Flow report, ${r.window.since} to ${r.window.until} (Grenada days)`,
    "",
    ...all.map(line),
    "",
    `Production releases in the window: ${r.releaseWait.releases.join(", ") || "none"}`,
    `Weekdays with no production release: ${r.skippedReleaseDays.length} (${r.skippedReleaseDays.join(", ") || "none"})`,
    `Estimated flow efficiency: ${efficiencyText(r)}`,
    "Note: this is a proxy, because builder time before the first commit is not visible.",
    "How to read this: issue age includes time waiting in the backlog. The figure divides medians taken from different groups of work, so treat it as a trend indicator, not an exact measure.",
  ].join("\n");
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const releases = fetchReleases();
  const bounds = windowBounds(args.since, args.until);
  const shippedByTag = {};
  if (releases.some((r) => inWindow(r.publishedAt, bounds))) fetchTags();
  releases.forEach((release, index) => {
    if (inWindow(release.publishedAt, bounds))
      shippedByTag[release.tagName] = shippedIn(
        releases[index - 1]?.tagName,
        release.tagName
      );
  });
  const report = buildReport({
    since: args.since,
    until: args.until,
    pulls: fetchPulls(args.since, args.until),
    releases,
    shippedByTag,
    issues: fetchIssues(args.since, args.until),
    today: grenadaDay(new Date().toISOString()),
  });
  console.log(
    args.json ? JSON.stringify(report, null, 2) : formatReport(report)
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(
      `flow-report failed: ${error.stderr?.toString().trim() || error.message}`
    );
    process.exitCode = 1;
  }
}
