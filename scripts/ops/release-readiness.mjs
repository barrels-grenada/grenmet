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
//   5. no `incident` issue is open,
// and prints a one-screen report. Exit 0 only when every check passes. The
// release request message must quote the report and the Staging Smoke run link.
// Read-only: it only calls `gh api` and `gh run`.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { latestReleaseTag } from "../ci/next-release-tag.mjs";
import { GRENMET_REPO } from "../lib/repo.mjs";

const VERSION = /^v\d+\.\d+\.\d+$/u;
const SHA = /^[0-9a-f]{40}$/u;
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

// A re-run adds a new check run with the same name: only the latest attempt
// (highest id) of each name counts.
export function latestPerName(checkRuns) {
  const latest = new Map();
  for (const run of checkRuns ?? []) {
    const known = latest.get(run.name);
    if (!known || (run.id ?? 0) > (known.id ?? 0)) latest.set(run.name, run);
  }
  return [...latest.values()];
}

export function checkCi(checkRuns) {
  const runs = latestPerName(checkRuns);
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

// `runs` are Staging Smoke runs newest first; `jobsOf(run)` lists a run's jobs.
// The run title carries the staging commit tested (staging-smoke.yml run-name).
export function checkSmoke(sha, runs, jobsOf) {
  const name = "Staging Smoke (smoke + journeys) on this exact commit";
  // Only automatic runs count: a manual dispatch title can carry any typed sha.
  const forSha = (runs ?? []).filter(
    (run) =>
      run.event === "workflow_run" &&
      String(run.displayTitle ?? "").includes(sha)
  );
  const newest = forSha[0];
  if (!newest) return result(name, false, "no Staging Smoke run for this sha");
  const jobs = jobsOf(newest);
  const bad = SMOKE_JOBS.filter(
    (job) => jobs.find((item) => item.name === job)?.conclusion !== "success"
  );
  const ok = newest.conclusion === "success" && bad.length === 0;
  let detail = "smoke, journeys and verify jobs passed";
  if (!ok)
    detail = `newest run is ${newest.conclusion ?? newest.status}; not green: ${
      bad.join(", ") || "none listed"
    }`;
  return result(name, ok, detail, newest.url);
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

export function renderReport({ version, sha, tag, checks }) {
  const ready = checks.every((check) => check.ok);
  const lines = [
    `Release readiness for ${version}: ${ready ? "READY" : "NOT READY"}`,
    `Staging commit: ${sha}`,
    `Production is at: ${tag ?? "unknown"}`,
    "",
    ...checks.flatMap((check) => [
      `${check.ok ? "PASS" : "FAIL"}  ${check.name}`,
      `      ${check.detail}${check.link ? `\n      ${check.link}` : ""}`,
    ]),
    "",
    ready
      ? "Ask the owner now: quote this report and the Staging Smoke link."
      : "Do not ask the owner for a release. Fix the failures above first.",
  ];
  return lines.join("\n");
}

export function run({ version, sha, gh, repo = GRENMET_REPO }) {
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
  const checkRuns = [];
  for (let page = 1; ; page += 1) {
    const batch = api(
      `repos/${repo}/commits/${sha}/check-runs?per_page=100&page=${page}`
    ).check_runs;
    checkRuns.push(...batch);
    if (batch.length < 100) break;
  }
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
  const checks = [
    checkNew(compare, tag),
    checkFiles(version, present),
    checkCi(checkRuns),
    checkSmoke(sha, smokeRuns, jobsOf),
    checkIncidents(incidents),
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
