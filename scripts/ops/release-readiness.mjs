#!/usr/bin/env node
// Release-readiness check (#3971). Run it BEFORE asking the owner for a release.
//
//   node scripts/ops/release-readiness.mjs --version v1.27.0 [--sha <staging sha>]
//
// For the staging commit (default: head of `staging`) it checks that
//   1. staging has commits that production does not (something new to ship),
//   2. the Commit blog post and docs/releases/vX.Y.Z.md exist on that commit,
//   3. CI is green on that commit,
//   4. the `Staging Smoke` run for that exact commit passed its smoke, journeys
//      and verify jobs (ADR-0081: the journeys run the staging commit's own tests),
//   5. no journey in that run skipped, unless it is on the written list
//      accepted-journey-skips.json and its review date has not passed (#4343),
//   6. no `incident` issue is open,
//   7. every public site on staging serves that commit (public-sites.mjs),
// and prints a one-screen report. Exit 0 only when every check passes. The
// release request message must quote the report and the Staging Smoke run link.
// The list in 5 is read at the judged commit, not from this checkout. A failed
// journey of a parked product (parked-journeys.json, #1634, also read at that
// commit) is a named warning and does not fail the report.
// Read-only: it only calls `gh api` and `gh run`.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { latestReleaseTag } from "../ci/next-release-tag.mjs";
import { newestChecks } from "../lib/newest-checks.mjs";
import { GRENMET_REPO } from "../lib/repo.mjs";
import {
  PARKED_FILE,
  PARKED_WARNING,
  parkedEntries,
} from "./parked-journeys.mjs";
import { describe, siteStates } from "./public-sites.mjs";

const VERSION = /^v\d+\.\d+\.\d+$/u;
const SHA = /^[0-9a-f]{40}$/u;
const JOURNEYS_JOB = "Staging journeys";
const JOURNEYS_STEP = "Run the journeys";
const ATTRIBUTED_STEP_LINE =
  /^[^\t]+\t(?!UNKNOWN STEP\t)[^\t]+\t\d{4}-\d{2}-\d{2}T/u;
const ACCEPTED_SKIPS = "scripts/ops/accepted-journey-skips.json";
const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const MAX_REVIEW_DAYS = 120;
const DAY_MS = 86_400_000;
const MAX_ERROR = 300;
const BLANKS = /[\s\p{Cc}]+/gu;
// A log line: optional "job<TAB>step<TAB>" (gh run view) and timestamp.
const LOG_PREFIX =
  /^(?:[^\t]*\t[^\t]*\t)?\uFEFF?(?:\d{4}-\d{2}-\d{2}T[\d:.]+Z )?/u;
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "gu");
const JOURNEY_LINE = /^(ok|skipped) \[[\w-]+\] (.+?)(?: \(retry #\d+\))?$/u;
const MISSING_HEADER = /^Journeys skipped for a missing secret: (\d+)$/u;
const BLOCK_ITEM = "    - ";
const COUNTS_LINE =
  /^journey counts: passed (\d+), skipped (\d+)(?:, warned (\d+))?, total (\d+)$/u;
const SMOKE_JOBS = [
  "Smoke test staging",
  "Staging journeys",
  "Record staging-verified images",
];
const NOT_FOUND = /HTTP 404|Not Found/u;
const PASSING = new Set(["success", "skipped", "neutral"]);

export function postPath(version) {
  return `apps/web/commit/content/posts/${version.replaceAll(".", "-")}.mdx`;
}

export function notesPath(version) {
  return `docs/releases/${version}.md`;
}

const result = (name, ok, detail, link = "") => ({ name, ok, detail, link });

export function checkNew(compare, tag) {
  const ahead = compare?.ahead_by;
  return result(
    "Staging has commits not in production",
    Number.isInteger(ahead) && ahead > 0,
    Number.isInteger(ahead)
      ? `${ahead} commit(s) ahead of ${tag}`
      : `could not compare with ${tag}`
  );
}

export function checkFiles(version, present) {
  const missing = [postPath(version), notesPath(version)].filter(
    (path) => !present.has(path)
  );
  return result(
    "Blog post and release notes on staging",
    missing.length === 0,
    missing.length === 0
      ? `${postPath(version)} and ${notesPath(version)} exist`
      : `missing on staging: ${missing.join(", ")}`
  );
}

// Two workflows can have a job with the same name: both Worker deploys call
// theirs "Deploy staging". So the newest attempt counts per workflow AND name,
// or a failed deploy hides behind the other one. A check run does not name its
// workflow, only its suite; `workflows` maps suite id to workflow path. A suite
// that is not in the map stands alone, so nothing in it can be hidden.
export function latestPerCheck(checkRuns, workflows = new Map()) {
  return newestChecks(
    (checkRuns ?? []).map((run) => {
      const suite = run.check_suite?.id;
      return { ...run, workflow: workflows.get(suite) ?? `suite ${suite}` };
    })
  );
}

export function checkCi(checkRuns, workflows) {
  const runs = latestPerCheck(checkRuns, workflows);
  const bad = runs.filter(
    (run) => run.status !== "completed" || !PASSING.has(run.conclusion)
  );
  const ok = runs.length > 0 && bad.length === 0;
  let detail = `${runs.length} checks, all passing`;
  if (runs.length === 0) detail = "no checks found for this commit";
  else if (bad.length > 0)
    detail = `${bad.length} not green: ${bad
      .slice(0, 4)
      .map((run) => `${run.name} (${run.conclusion ?? run.status})`)
      .join(", ")}`;
  return result("CI green on the commit", ok, detail);
}

// `runs` are Staging Smoke runs newest first. The run title carries the staging
// commit tested (staging-smoke.yml run-name). Only automatic runs count: a
// manual dispatch title can carry any typed sha.
function newestSmokeRun(sha, runs) {
  return (runs ?? []).find(
    (run) =>
      run.event === "workflow_run" &&
      String(run.displayTitle ?? "").includes(sha)
  );
}

// `jobsOf(run)` lists a run's jobs.
export function checkSmoke(sha, runs, jobsOf) {
  const name = "Staging Smoke (smoke + journeys) on this exact commit";
  const newest = newestSmokeRun(sha, runs);
  if (!newest) return result(name, false, "no Staging Smoke run for this sha");
  let bad;
  try {
    const jobs = jobsOf(newest);
    bad = SMOKE_JOBS.filter(
      (job) => jobs.find((item) => item.name === job)?.conclusion !== "success"
    );
  } catch (error) {
    return result(
      name,
      false,
      `could not read Staging Smoke jobs: ${oneLine(error?.message)}`,
      newest.url
    );
  }
  const ok = newest.conclusion === "success" && bad.length === 0;
  let detail = "smoke, journeys and verify jobs passed";
  if (!ok)
    detail = `newest run is ${newest.conclusion ?? newest.status}; not green: ${
      bad.join(", ") || "none listed"
    }`;
  return result(name, ok, detail, newest.url);
}

// The title of a block line without the label skip-report.ts adds. Plain string
// work: a pattern for this slows badly on a long line.
function blockTitle(line) {
  const text = line.slice(BLOCK_ITEM.length);
  if (!text.endsWith("]")) return text;
  const at = text.lastIndexOf(" [");
  return at > 0 && text.slice(at).includes("accepted skip")
    ? text.slice(0, at)
    : text;
}

/** Passed plus skipped is every journey, and every skip was read by name. */
function countsAgree(counts, journeys, warned) {
  if (counts.length !== 1) return false;
  const [passed, skipped, warnings, total] = counts[0];
  return (
    passed + skipped + warnings === total &&
    skipped === journeys.size &&
    warnings === warned.size
  );
}

// Reads one log line into `seen`: a block header, a line of that block, or a
// line outside it.
function readLine(seen, line) {
  const header = MISSING_HEADER.exec(line);
  if (header) {
    seen.announced += Number(header[1]);
    seen.inBlock = true;
    return;
  }
  if (seen.inBlock && line.startsWith("  ")) {
    if (line.startsWith(BLOCK_ITEM)) seen.missing.add(blockTitle(line));
    return;
  }
  seen.inBlock = false;
  const journey = JOURNEY_LINE.exec(line);
  const count = COUNTS_LINE.exec(line);
  if (journey?.[1] === "skipped") seen.skipped.add(journey[2]);
  if (journey?.[1] === "ok") seen.passes.add(journey[2]);
  if (count) seen.counts.push(count.slice(1).map((n) => Number(n ?? 0)));
  if (line.startsWith(`${PARKED_WARNING}: `))
    seen.warned.add(line.slice(PARKED_WARNING.length + 2));
  if (line === "run passed") seen.passed = true;
}

/**
 * The skipped journeys in a journeys job log: every per-test `skipped` line of
 * safe-list-reporter.ts plus the missing-account block of skip-report.ts, so a
 * skip counts whatever its reason says. `complete` is false unless the report
 * finished and passed, the block adds up, and the skips read here are as many
 * as the reporter's one counts line says, so a line that cannot be read is
 * never dropped quietly. Named passes are informational.
 */
export function parseJourneysLog(log) {
  const seen = {
    passes: new Set(),
    skipped: new Set(),
    missing: new Set(),
    warned: new Set(),
    counts: [],
    passed: false,
    announced: 0,
    inBlock: false,
  };
  for (const raw of String(log ?? "").split("\n"))
    readLine(seen, raw.replace(ANSI, "").replace(LOG_PREFIX, "").trimEnd());
  const { passes, skipped, missing, warned, counts, passed, announced } = seen;
  const journeys = new Set([...skipped, ...missing]);
  return {
    complete:
      passed &&
      missing.size === announced &&
      countsAgree(counts, journeys, warned),
    ...(warned.size > 0 && { warned: [...warned] }),
    passes: [...passes].filter(
      (journey) => !(journeys.has(journey) || warned.has(journey))
    ),
    skips: [...journeys].map((journey) => ({
      journey,
      missingAccount: missing.has(journey),
    })),
  };
}

/** The calendar date in Grenada, where a review date ends. */
export function grenadaDate(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Grenada",
  }).format(now);
}

// A date that exists: 2027-02-31 and 9999-99-99 do not.
function isRealDate(text) {
  if (!DATE.test(text ?? "")) return false;
  const at = Date.parse(`${text}T00:00:00Z`);
  return !Number.isNaN(at) && new Date(at).toISOString().startsWith(text);
}

function validAccepted(list) {
  return (
    Array.isArray(list) &&
    list.every(
      (item) =>
        typeof item?.journey === "string" &&
        Number.isInteger(item.issue) &&
        isRealDate(item.reviewBy)
    )
  );
}

function reviewDateProblem(reviewBy, today) {
  if (!isRealDate(reviewBy)) return "no real review date";
  const ahead = (Date.parse(reviewBy) - Date.parse(today)) / DAY_MS;
  if (ahead < 0) return `review date ${reviewBy} passed`;
  if (ahead > MAX_REVIEW_DAYS)
    return `review date ${reviewBy} is more than ${MAX_REVIEW_DAYS} days ahead`;
  return "";
}

function judgeSkip(skip, accepted, today) {
  const cause = skip.missingAccount ? "missing account" : "skipped";
  // A quarantine names a file, not its journeys, so no entry can cover it.
  if (skip.journey.startsWith("quarantine > "))
    return {
      ok: false,
      line: `- ${skip.journey} (NOT ACCEPTED: a quarantine cannot be accepted; fix or delete the test)`,
    };
  const entry = accepted.find((item) => item.journey === skip.journey);
  let verdict = "NOT ACCEPTED";
  let ok = false;
  if (entry) {
    const refused = reviewDateProblem(entry.reviewBy, today);
    ok = refused === "";
    verdict = ok
      ? `accepted, #${entry.issue}, review by ${entry.reviewBy}`
      : `NOT ACCEPTED: ${refused}, #${entry.issue}`;
  }
  return { ok, line: `- ${skip.journey} (${cause}; ${verdict})` };
}

const JOURNEYS_CHECK = "No required journey skipped";

/** `accepted` is the parsed accepted-journey-skips.json; `today` is the Grenada date. */
export function checkJourneySkips(log, accepted, today, link = "") {
  const fail = (detail) => result(JOURNEYS_CHECK, false, detail, link);
  // An unreadable date compares as neither past nor far, so it would accept all.
  if (!isRealDate(today)) return fail("today's date could not be read");
  if (!validAccepted(accepted))
    return fail(
      "accepted-journey-skips.json is invalid: each entry needs journey, issue and a real reviewBy date"
    );
  const { complete, passes, skips } = parseJourneysLog(log);
  if (!complete)
    return fail(
      "could not read a complete, passing journeys report in the Staging journeys log: the run must pass and its one counts line must match the skips listed (a run of a commit whose reporter prints no counts line reads this way)"
    );
  const review = accepted
    .filter(({ journey }) => passes.includes(journey))
    .map(
      ({ journey, issue }) =>
        `- ${journey} (accepted but did not skip; review #${issue})`
    );
  if (skips.length === 0)
    return result(
      JOURNEYS_CHECK,
      true,
      ["no journey skipped", ...review].join("\n      "),
      link
    );
  const judged = skips.map((skip) => judgeSkip(skip, accepted, today));
  const blocked = judged.filter((item) => !item.ok).length;
  const head =
    blocked === 0
      ? `${skips.length} skipped, all on the accepted list:`
      : `${skips.length} skipped, ${blocked} not accepted:`;
  return result(
    JOURNEYS_CHECK,
    blocked === 0,
    [head, ...judged.map((item) => item.line), ...review].join("\n      "),
    link
  );
}

const PARKED_CHECK = "Parked-product journeys (warn only)";

/**
 * Reports failed parked journeys and review dates. `parked` reads the judged
 * commit's list. A log warning for an unlisted journey fails the report.
 */
export function checkParked(log, parked, today, link = "") {
  const { complete, warned = [] } = parseJourneysLog(log);
  const done = (ok, detail, warn = false) => ({
    ...result(PARKED_CHECK, ok, detail, link),
    warn,
  });
  let entries = [];
  try {
    entries = parked();
  } catch {
    // Nothing is parked, so every warning below is refused.
  }
  const review = entries.flatMap(({ spec, reviewBy, issue }) => {
    const problem = reviewDateProblem(reviewBy, today);
    const reference = Number.isInteger(issue) ? `, #${issue}` : "";
    return problem ? [`- ${spec} (${problem}${reference})`] : [];
  });
  const list = new Set(entries.map(({ spec }) => spec));
  // The title is "project > spec file > ...".
  const unlisted = warned.filter((title) => !list.has(title.split(" > ")[1]));
  const lines = warned.map((title) =>
    unlisted.includes(title)
      ? `- ${title} (NOT PARKED on this commit: it blocks)`
      : `- ${title} (${PARKED_WARNING})`
  );
  let summary = "no parked journey failed";
  // checkJourneySkips already fails an unreadable log.
  if (warned.length > 0) summary = `${warned.length} failed:`;
  else if (!complete) summary = "not read: no complete journeys report";
  return done(
    unlisted.length === 0,
    [summary, ...lines, ...review].join("\n      "),
    unlisted.length === 0 && (warned.length > 0 || review.length > 0)
  );
}

export function parkedAt(api, repo, sha) {
  const file = api(`repos/${repo}/contents/${PARKED_FILE}?ref=${sha}`);
  return parkedEntries(Buffer.from(file.content, "base64").toString("utf8"));
}

// The list on the judged commit, so a journey renamed or accepted there is
// judged by its own list. The file is owner-merge.
function acceptedAt(api, repo, sha) {
  try {
    const file = api(`repos/${repo}/contents/${ACCEPTED_SKIPS}?ref=${sha}`);
    return JSON.parse(Buffer.from(file.content, "base64").toString("utf8"));
  } catch (error) {
    throw new Error(
      `${ACCEPTED_SKIPS} could not be read at ${sha}: ${error?.message}`
    );
  }
}

// Raw error text must not add lines to the report.
function oneLine(text) {
  return String(text).replace(BLANKS, " ").slice(0, MAX_ERROR);
}

// When gh identifies steps, the rest of the job cannot supply the receipt.
function journeyStepLog(log) {
  const lines = log.split("\n");
  // Some gh versions label the whole job UNKNOWN STEP. Keep the full report
  // completeness check used for those and for plain logs.
  if (!lines.some((line) => ATTRIBUTED_STEP_LINE.test(line))) return log;
  const prefix = `${JOURNEYS_JOB}\t${JOURNEYS_STEP}\t`;
  return lines.filter((line) => line.startsWith(prefix)).join("\n");
}

// Any failure to read the run, its log or the list is NOT READY, never a pass.
function journeyChecks({ sha, runs, jobsOf, gh, accepted, parked, today }) {
  try {
    const smoke = newestSmokeRun(sha, runs);
    if (!smoke)
      return [
        result(JOURNEYS_CHECK, false, "no Staging Smoke run for this sha"),
      ];
    if (smoke.status !== "completed" || smoke.conclusion !== "success")
      return [
        result(
          JOURNEYS_CHECK,
          false,
          `newest Staging Smoke run is ${smoke.status ?? "unknown"} (${smoke.conclusion ?? "no conclusion"})`,
          smoke.url
        ),
      ];
    const job = jobsOf(smoke).find((item) => item.name === JOURNEYS_JOB);
    if (!job)
      return [result(JOURNEYS_CHECK, false, "no Staging journeys job to read")];
    if (job.status !== "completed" || job.conclusion !== "success")
      return [
        result(
          JOURNEYS_CHECK,
          false,
          `Staging journeys job is ${job.status ?? "unknown"} (${job.conclusion ?? "no conclusion"})`,
          smoke.url
        ),
      ];
    const log = gh(["run", "view", "--job", String(job.id), "--log"]);
    const scopedLog = journeyStepLog(log);
    return [
      checkJourneySkips(scopedLog, accepted(), today, smoke.url),
      checkParked(scopedLog, parked, today, smoke.url),
    ];
  } catch (error) {
    return [
      result(
        JOURNEYS_CHECK,
        false,
        `could not read the skipped journeys: ${oneLine(error?.message)}`
      ),
    ];
  }
}

export function checkIncidents(open) {
  const list = open ?? [];
  return result(
    "No open incident",
    list.length === 0,
    list.length === 0
      ? "none open"
      : `open: ${list.map((issue) => `#${issue.number}`).join(", ")}`
  );
}

// A read that fails is NOT READY, never a pass.
function checkSites(sha, api, repo) {
  const name = "Public sites on staging serve this commit";
  try {
    const { ok, detail } = describe(
      siteStates({ sha, env: "staging", api, repo })
    );
    return result(name, ok, detail);
  } catch (error) {
    return result(name, false, `could not be read: ${oneLine(error?.message)}`);
  }
}

function mark(check) {
  if (!check.ok) return "FAIL";
  return check.warn ? "WARN" : "PASS";
}

export function renderReport({ version, sha, tag, checks }) {
  const ready = checks.every((check) => check.ok);
  const lines = [
    `Release readiness for ${version}: ${ready ? "READY" : "NOT READY"}`,
    `Staging commit: ${sha}`,
    `Production is at: ${tag ?? "unknown"}`,
    "",
    ...checks.flatMap((check) => [
      `${mark(check)}  ${check.name}`,
      `      ${check.detail}${check.link ? `\n      ${check.link}` : ""}`,
    ]),
    "",
    ready
      ? "Ask the owner now: quote this report and the Staging Smoke link."
      : "Do not ask the owner for a release. Fix the failures above first.",
  ];
  return lines.join("\n");
}

export function run({
  version,
  sha,
  gh,
  repo = GRENMET_REPO,
  today = grenadaDate(),
}) {
  if (!VERSION.test(version)) throw new Error("version must look like v1.27.0");
  if (!SHA.test(sha)) throw new Error("sha must be a full 40-character commit");
  const api = (path) => JSON.parse(gh(["api", path]));
  const tag = latestReleaseTag(
    JSON.parse(
      gh(["release", "list", "--limit", "20", "--json", "tagName"])
    ).map((item) => item.tagName)
  );
  if (tag && (version === tag || latestReleaseTag([tag, version]) !== version))
    throw new Error(`${version} is not newer than the latest release ${tag}`);
  const compare = tag ? api(`repos/${repo}/compare/${tag}...${sha}`) : null;
  const present = new Set();
  for (const path of [postPath(version), notesPath(version)]) {
    try {
      api(`repos/${repo}/contents/${path}?ref=${sha}`);
      present.add(path);
    } catch (error) {
      // Only a 404 means the file is not on that commit; anything else must
      // not read as "missing" or "present", so fail closed.
      if (!NOT_FOUND.test(`${error?.message} ${error?.stderr}`))
        throw new Error(`could not read ${path} on ${sha}: ${error?.message}`);
    }
  }
  const pages = (path, key) => {
    const items = [];
    for (let page = 1; ; page += 1) {
      const batch = api(`${path}per_page=100&page=${page}`)[key];
      items.push(...batch);
      if (batch.length < 100) return items;
    }
  };
  const checkRuns = pages(
    `repos/${repo}/commits/${sha}/check-runs?`,
    "check_runs"
  );
  const workflows = new Map(
    pages(`repos/${repo}/actions/runs?head_sha=${sha}&`, "workflow_runs").map(
      (item) => [item.check_suite_id, item.path]
    )
  );
  const smokeRuns = JSON.parse(
    gh([
      "run",
      "list",
      "--workflow",
      "staging-smoke.yml",
      "--limit",
      "30",
      "--json",
      "databaseId,displayTitle,event,conclusion,status,url",
    ])
  );
  const jobsOf = (smoke) =>
    api(`repos/${repo}/actions/runs/${smoke.databaseId}/jobs?per_page=100`)
      .jobs;
  const incidents = JSON.parse(
    gh([
      "issue",
      "list",
      "--label",
      "incident",
      "--state",
      "open",
      "--json",
      "number",
    ])
  );
  const parked = () => parkedAt(api, repo, sha);
  const journeyResults = journeyChecks({
    sha,
    runs: smokeRuns,
    jobsOf,
    gh,
    accepted: () => acceptedAt(api, repo, sha),
    parked,
    today,
  });
  if (journeyResults.length === 1) {
    // Review dates are useful even when there is no staging log to judge.
    const review = checkParked("", parked, today);
    if (review.warn) journeyResults.push(review);
  }
  const checks = [
    checkNew(compare, tag),
    checkFiles(version, present),
    checkCi(checkRuns, workflows),
    checkSmoke(sha, smokeRuns, jobsOf),
    ...journeyResults,
    checkIncidents(incidents),
    checkSites(sha, api, repo),
  ];
  return { checks, report: renderReport({ version, sha, tag, checks }) };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { values } = parseArgs({
    options: { version: { type: "string" }, sha: { type: "string" } },
  });
  // `gh api` takes the repository in its path; the other commands take -R.
  const gh = (args) =>
    execFileSync(
      "gh",
      args[0] === "api" ? args : [...args, "-R", GRENMET_REPO],
      { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }
    );
  const sha =
    values.sha ??
    JSON.parse(gh(["api", `repos/${GRENMET_REPO}/commits/staging`])).sha;
  try {
    const { checks, report } = run({ version: values.version ?? "", sha, gh });
    console.log(report);
    process.exitCode = checks.every((check) => check.ok) ? 0 : 1;
  } catch (error) {
    console.log(
      `Release readiness: NOT READY (check failed closed): ${error.message}`
    );
    process.exitCode = 1;
  }
}
