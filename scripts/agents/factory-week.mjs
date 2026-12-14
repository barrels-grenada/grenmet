#!/usr/bin/env node
// Weekly factory report from the PR run records that land-flow.mjs posts after
// each merge, plus reverts. Read-only by default: it prints the report;
// `--write` also saves it to docs/agents/factory-reports/<week>.md.
//
// Usage: node scripts/agents/factory-week.mjs [--since YYYY-MM-DD] [--repo owner/name]
//          [--trust login,login] [--write]
//
// Reads merged PRs into dev since the date (default: seven days ago). A PR with
// no record counts as "no record": it is left out of every rate except the
// merged count, never counted as zero tokens or zero rounds. Comment text is
// data: only the fenced JSON of comments by the repository owner's account is
// parsed, and nothing in it is executed.
//
// Reverts: a merged PR titled `Revert "<subject>"` or a commit on origin/dev
// whose subject starts `Revert "` counts a merged PR as reverted only when it
// names that PR's own number (`Merge pull request #N`, `(#N)`, `Reverts
// owner/repo#N`), its exact title, or its merge commit sha. Anything unmatched
// is counted, so the revert rate is a floor.
//
// Trust: only records by --trust logins count (default: the repository owner
// and the account `gh api user` reports); the rest are counted as skipped.

import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { GRENMET_REPO } from "../lib/repo.mjs";
import { parseRecords } from "./run-record.mjs";

const DEFAULT_REPO = GRENMET_REPO;
const REPO_SLUG = /^[\w.-]+\/[\w.-]+$/u;
const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const REVERT_TITLE = /^Revert "/u;
const REVERT_INNER = /^Revert "(.*)"\s*$/su;
const MERGE_REF = /Merge pull request #(\d+)/u;
const TRAILING_REF = /\(#(\d+)\)\s*$/u;
const REVERTS_REF = /\bReverts [\w.-]+\/[\w.-]+#(\d+)/gu;
const SHA_REF = /\b[0-9a-f]{40}\b/gu;
const COMMIT_SEP = "\u001e";
const FIELD_SEP = "\u001f";
const DAY_MS = 86_400_000;
const WEEK_DAYS = 7;
const PERCENT = 100;
const PR_LIMIT = 500;
const GH_BUFFER = 64 * 1024 * 1024;
const ROUND_BUCKETS = ["0", "1", "2", "3+"];
const REPORT_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "docs",
  "agents",
  "factory-reports"
);

function defaultGh(args) {
  const result = spawnSync("gh", args, {
    encoding: "utf8",
    maxBuffer: GH_BUFFER,
  });
  return {
    status: result.status ?? 1,
    stderr: result.stderr ?? "",
    stdout: result.stdout ?? "",
  };
}

function defaultGit(args) {
  const result = spawnSync("git", args, {
    encoding: "utf8",
    maxBuffer: GH_BUFFER,
  });
  return { status: result.status ?? 1, stdout: result.stdout ?? "" };
}

/** ISO week label like 2026-W49 for a date. */
export function isoWeek(date) {
  const day = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
  );
  day.setUTCDate(day.getUTCDate() + 4 - (day.getUTCDay() || WEEK_DAYS));
  const yearStart = Date.UTC(day.getUTCFullYear(), 0, 1);
  const week = Math.ceil(
    ((day.getTime() - yearStart) / DAY_MS + 1) / WEEK_DAYS
  );
  return `${day.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

export function parseArgs(argv, now = new Date()) {
  const options = {
    trust: undefined,
    repo: DEFAULT_REPO,
    since: new Date(now.getTime() - WEEK_DAYS * DAY_MS)
      .toISOString()
      .slice(0, 10),
    write: false,
  };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--write") options.write = true;
    else if (arg === "--since") options.since = argv[++index] ?? "";
    else if (arg === "--trust")
      options.trust = (argv[++index] ?? "")
        .split(",")
        .map((login) => login.trim().toLowerCase())
        .filter(Boolean);
    else if (arg === "--repo") options.repo = argv[++index] ?? "";
    else throw new Error(`unexpected argument '${arg}'`);
  }
  if (!DATE.test(options.since)) throw new Error("--since takes YYYY-MM-DD");
  if (!REPO_SLUG.test(options.repo)) throw new Error("--repo takes owner/name");
  return options;
}

/**
 * Latest valid `pr` record about this PR by a trusted login; `skipped` counts
 * valid records by anyone else (data from an untrusted author is ignored).
 */
export function prRecord(pull, trusted) {
  let found;
  let skipped = 0;
  for (const comment of pull.comments ?? []) {
    const trustedAuthor = trusted.has(
      String(comment.author?.login).toLowerCase()
    );
    const { records } = parseRecords(String(comment.body ?? ""));
    for (const record of records) {
      if (record.kind !== "pr" || record.pr !== pull.number) continue;
      if (trustedAuthor) found = record;
      else skipped++;
    }
  }
  return { record: found, skipped };
}

/** Tokens for one record: summed over roles; undefined when none recorded. */
export function recordTokens(record) {
  let total;
  for (const role of record.roles ?? []) {
    const value =
      role.total_tokens ??
      (role.input_tokens === undefined && role.output_tokens === undefined
        ? undefined
        : (role.input_tokens ?? 0) + (role.output_tokens ?? 0));
    if (value !== undefined) total = (total ?? 0) + value;
  }
  return total;
}

function revertHits(revert, { byTitle, byNumber, bySha }) {
  const inner = REVERT_INNER.exec(revert.subject)?.[1] ?? "";
  const hits = new Set();
  const number = (value) => {
    if (byNumber.has(Number(value))) hits.add(Number(value));
  };
  if (byTitle.has(inner)) hits.add(byTitle.get(inner));
  for (const ref of [MERGE_REF, TRAILING_REF]) {
    const match = ref.exec(inner);
    if (match) number(match[1]);
  }
  for (const match of String(revert.body ?? "").matchAll(REVERTS_REF))
    number(match[1]);
  for (const match of `${revert.subject} ${revert.body ?? ""}`.matchAll(
    SHA_REF
  ))
    if (bySha.has(match[0])) hits.add(bySha.get(match[0]));
  return hits;
}

/**
 * Reverts: each is { subject, body }. Returns the merged PR numbers it
 * reverted (matched by own number, exact title or merge commit sha) and how
 * many reverts matched no merged PR.
 */
export function revertedPrs(reverts, merged) {
  const lookup = {
    byTitle: new Map(merged.map((pull) => [pull.title, pull.number])),
    byNumber: new Set(merged.map((pull) => pull.number)),
    bySha: new Map(
      merged
        .filter((pull) => pull.mergeCommit?.oid)
        .map((pull) => [
          String(pull.mergeCommit.oid).toLowerCase(),
          pull.number,
        ])
    ),
  };
  const named = new Set();
  let unmatched = 0;
  for (const revert of reverts) {
    const hits = revertHits(revert, lookup);
    for (const hit of hits) named.add(hit);
    if (hits.size === 0) unmatched++;
  }
  return { named, unmatched };
}

const rate = (part, whole) =>
  whole === 0
    ? "n/a"
    : `${Math.round((part / whole) * PERCENT)}% (${part}/${whole})`;

export function summarise(pulls, commits, trusted) {
  const revertPulls = pulls.filter((pull) => REVERT_TITLE.test(pull.title));
  const work = pulls.filter((pull) => !REVERT_TITLE.test(pull.title));
  const { named, unmatched } = revertedPrs(
    [
      ...revertPulls.map((pull) => ({ body: pull.body, subject: pull.title })),
      ...commits.filter((commit) => REVERT_TITLE.test(commit.subject)),
    ],
    work
  );
  const records = [];
  let skipped = 0;
  for (const pull of work) {
    const found = prRecord(pull, trusted);
    skipped += found.skipped;
    if (found.record) records.push(found.record);
  }
  const tokens = records
    .map((record) => recordTokens(record))
    .filter((value) => value !== undefined);
  const rounds = Object.fromEntries(ROUND_BUCKETS.map((key) => [key, 0]));
  for (const record of records)
    rounds[record.ci_rounds >= 3 ? "3+" : String(record.ci_rounds)]++;
  const sum = tokens.reduce((a, b) => a + b, 0);
  return {
    browserChecked: records.filter((record) => record.browser_check === true)
      .length,
    firstPass: records.filter((record) => record.review_rounds === 0).length,
    merged: work.length,
    noRecord: work.length - records.length,
    recorded: records.length,
    reverted: [...named].sort((a, b) => a - b),
    revertsUnmatched: unmatched,
    rounds,
    skipped,
    tokenPrs: tokens.length,
    tokensMean:
      tokens.length === 0 ? undefined : Math.round(sum / tokens.length),
  };
}

export function render(summary, { since, week }) {
  const lines = [
    `# Factory report ${week}`,
    "",
    `Merged pull requests into dev since ${since}, from the run records that land-flow posts on each PR and from reverts. A pull request with no record is left out of every rate below; it is never counted as zero.`,
    "",
    `- Merged PRs (revert PRs excluded): ${summary.merged}`,
    `- Run record: ${summary.recorded} PRs have one; ${summary.noRecord} have no record at all (land-flow never ran or did not finish)`,
    `- Records skipped for an untrusted author: ${summary.skipped}`,
    `- Cost per merged PR in tokens: ${summary.tokensMean === undefined ? "not recorded" : `${summary.tokensMean.toLocaleString("en-US")} mean over ${summary.tokenPrs} PRs`}; of the ${summary.recorded} PRs with a record, ${summary.recorded - summary.tokenPrs} have a record without tokens (no tokens file was supplied); the ${summary.noRecord} with no record are not in this figure either`,
    `- First-pass review rate (review_rounds == 0): ${rate(summary.firstPass, summary.recorded)}`,
    `- CI rounds: ${ROUND_BUCKETS.map((key) => `${key}: ${summary.rounds[key]}`).join(", ")}`,
    `- Revert rate: ${rate(summary.reverted.length, summary.merged)}${summary.reverted.length > 0 ? ` (reverted: ${summary.reverted.map((n) => `#${n}`).join(", ")})` : ""}; a floor: ${summary.revertsUnmatched} revert(s) named no merged PR by number, title or merge commit and are not counted`,
    `- Share with a browser check: ${rate(summary.browserChecked, summary.recorded)}`,
    "",
  ];
  return lines.join("\n");
}

export function run(
  argv,
  { gh = defaultGh, git = defaultGit, now = new Date(), out = console.log } = {}
) {
  const options = parseArgs(argv, now);
  const listed = gh([
    "pr",
    "list",
    "--repo",
    options.repo,
    "--state",
    "merged",
    "--base",
    "dev",
    "--search",
    `merged:>=${options.since}`,
    "--limit",
    String(PR_LIMIT),
    "--json",
    "number,title,body,comments,mergeCommit",
  ]);
  if (listed.status !== 0) throw new Error("gh could not list merged PRs");
  const pulls = JSON.parse(listed.stdout);
  const log = git([
    "log",
    "origin/dev",
    `--since=${options.since}`,
    '--grep=^Revert "',
    `--format=%s${FIELD_SEP}%b${COMMIT_SEP}`,
  ]);
  const commits =
    log.status === 0
      ? log.stdout
          .split(COMMIT_SEP)
          .map((chunk) => chunk.trimStart())
          .filter((chunk) => chunk.trim() !== "")
          .map((chunk) => {
            const [subject, body] = chunk.split(FIELD_SEP);
            return { body: body ?? "", subject };
          })
      : [];
  const me = gh(["api", "user"]);
  const trusted = new Set(
    options.trust ?? [options.repo.split("/")[0].toLowerCase()]
  );
  if (options.trust === undefined && me.status === 0)
    try {
      {
        const login = JSON.parse(me.stdout).login;
        if (typeof login === "string") trusted.add(login.toLowerCase());
      }
    } catch {
      // the owner alone is trusted when the account cannot be read
    }
  const text = render(summarise(pulls, commits, trusted), {
    since: options.since,
    week: isoWeek(now),
  });
  out(text);
  if (options.write) {
    mkdirSync(REPORT_DIR, { recursive: true });
    const file = join(REPORT_DIR, `${isoWeek(now)}.md`);
    writeFileSync(file, `${text}\n`);
    out(`wrote ${file}`);
  }
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (error) {
    console.error(
      `factory-week: ${error instanceof Error ? error.message : error}`
    );
    process.exitCode = 2;
  }
}
