// Measures what pull-request check selection would have saved (#2623).
//
// For recently merged pull requests into `dev`, applies the path map of
// select-checks.mjs (rollout `on`) to each changed-file list and adds up the
// check runs on the head commit that belong to a skipped group, using their
// real durations. Read-only; it changes no check and no selection.
//
//   node scripts/ci/selection-measure.mjs [--repo owner/name] [--limit 30]
//
// Needs the `gh` CLI with read access.

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { GRENMET_REPO } from "../lib/repo.mjs";
import { CODEQL_LANGUAGES, GROUPS, selectChecks } from "./select-checks.mjs";
import { GROUP_CHECKS } from "./selection-report.mjs";

/** Group names a rollout-`on` decision skips. */
export function skippedGroups(decision) {
  return [
    ...GROUPS.filter((group) => !decision[group]),
    ...CODEQL_LANGUAGES.filter((l) => !decision.codeql.includes(l)).map(
      (l) => `codeql:${l}`
    ),
  ];
}

/**
 * One pull request: the check runs (`{ name, minutes }`) its skipped groups
 * stand for. `runs` are the head commit's check runs.
 */
export function measurePullRequest(pr, runs) {
  const decision = selectChecks(
    pr.files.map((file) => file.path),
    {
      mode: "affected",
      baseRef: "dev",
      labels: (pr.labels ?? []).map((label) => label.name),
      rollout: "on",
    }
  );
  const skipped = decision.full ? [] : skippedGroups(decision);
  const jobs = runs.filter((run) =>
    skipped.some((group) =>
      (GROUP_CHECKS[group] ?? []).some((prefix) => run.name.startsWith(prefix))
    )
  );
  return {
    pr: pr.number,
    reason: decision.reason,
    skippedGroups: skipped,
    jobs: jobs.length,
    totalJobs: runs.length,
    minutes: jobs.reduce((sum, run) => sum + run.minutes, 0),
  };
}

export function summarize(rows) {
  const sum = (key) => rows.reduce((total, row) => total + row[key], 0);
  return {
    pullRequests: rows.length,
    withSkips: rows.filter((row) => row.jobs > 0).length,
    jobsSkipped: sum("jobs"),
    jobsTotal: sum("totalJobs"),
    minutesSaved: Math.round(sum("minutes")),
  };
}

export function headRuns(sha, repository, gh) {
  return gh([
    "api",
    "--paginate",
    `repos/${repository}/commits/${sha}/check-runs?per_page=100`,
    "--jq",
    ".check_runs[] | select(.started_at and .completed_at) | [.name, .started_at, .completed_at] | @tsv",
  ])
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [name, start, end] = line.split("\t");
      return { name, minutes: (Date.parse(end) - Date.parse(start)) / 60_000 };
    });
}

export function measure({ repository, limit, gh }) {
  const prs = JSON.parse(
    gh([
      "pr",
      "list",
      "--repo",
      repository,
      "--state",
      "merged",
      "--base",
      "dev",
      "--limit",
      String(limit),
      "--json",
      "number,files,labels,headRefOid",
    ])
  );
  return prs.map((pr) =>
    measurePullRequest(pr, headRuns(pr.headRefOid, repository, gh))
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (name, fallback) => {
    const index = process.argv.indexOf(name);
    return index > 0 ? process.argv[index + 1] : fallback;
  };
  const gh = (args) =>
    execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const rows = measure({
    repository: arg("--repo", GRENMET_REPO),
    limit: Number(arg("--limit", "30")),
    gh,
  });
  for (const row of rows)
    console.log(
      `#${row.pr}\t${row.jobs}/${row.totalJobs} jobs\t${Math.round(row.minutes)} min\t${row.skippedGroups.join(",") || "-"}\t${row.reason}`
    );
  console.log(JSON.stringify(summarize(rows)));
}
