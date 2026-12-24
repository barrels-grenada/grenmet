#!/usr/bin/env node
// Keeps the eight API test shards even (apps/api/fastapi/tests/sharding.py).
//
//   status              how many test files have no measured time (reads files only)
//   refresh [--runs 5]  download the JUnit reports of the newest green merge queue
//                       runs and write the median seconds per file to
//                       apps/api/fastapi/tests/shard_durations.json
//
// A CI run is as long as its slowest shard, and a file without a measured time is
// weighed by its number of tests, which is a guess. Merge queue runs are used because
// they run the whole suite; the median over several runs keeps one slow CI machine
// from looking like a slow test. `refresh` needs `gh`, `uv` and access to GitHub's
// artifact storage. It only writes the JSON file: review and commit it like any change.

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const API = join(repoRoot, "apps/api/fastapi");
const REPO = "barrels-grenada/grenmet";
const DEFAULT_RUNS = 5;
const SHARDS = 8;
const PERCENT = 100;
const EXIT_ERROR = 2;
const TEST_FILE = /(?:^|\/)test_[^/]+\.py$/u;
const REPORT = /^backend-test-results-shard-\d+$/u;

/** Test files and measurements that do not match: {files, unmeasured, gone}. */
export function coverage(files, durations) {
  const known = new Set(files);
  return {
    files: files.length,
    gone: Object.keys(durations).filter((key) => !known.has(key)),
    unmeasured: files.filter((file) => !(file in durations)),
  };
}

/** The newest runs that still have a report for every shard. */
export function fullRuns(runs, artifactsOf, limit) {
  const chosen = [];
  for (const run of runs) {
    if (chosen.length >= limit) break;
    const reports = artifactsOf(run).filter(
      (artifact) => !artifact.expired && REPORT.test(artifact.name)
    );
    if (new Set(reports.map((report) => report.name)).size >= SHARDS)
      chosen.push(run);
  }
  return chosen;
}

function run(command, args, cwd = repoRoot) {
  const r = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0)
    throw new Error(
      `${command} ${args.slice(0, 2).join(" ")} failed: ${(r.stderr || r.error?.message || "").trim()}`
    );
  return r.stdout;
}

const api = (path) =>
  JSON.parse(run("gh", ["api", `repos/${REPO}/actions/${path}`]));

function status() {
  const files = readdirSync(join(API, "tests"), { recursive: true })
    .map((file) => `tests/${file}`)
    .filter((file) => TEST_FILE.test(file));
  const measured = join(API, "tests/shard_durations.json");
  const durations = existsSync(measured)
    ? JSON.parse(readFileSync(measured, "utf8"))
    : {};
  const { gone, unmeasured } = coverage(files, durations);
  const share = Math.round((unmeasured.length / files.length) * PERCENT);
  console.log(
    `${unmeasured.length} of ${files.length} API test files have no measured time (${share}%); ${gone.length} measurements belong to files that are gone`
  );
}

function refresh(limit) {
  const { workflow_runs: runs } = api(
    "workflows/ci-api.yml/runs?event=merge_group&status=success&per_page=30"
  );
  const chosen = fullRuns(
    runs.map((item) => item.id),
    (id) => api(`runs/${id}/artifacts?per_page=100`).artifacts,
    limit
  );
  if (chosen.length === 0)
    throw new Error("no green merge queue run still has all its reports");
  const dir = mkdtempSync(join(tmpdir(), "shard-durations-"));
  try {
    for (const id of chosen)
      run("gh", [
        "run",
        "download",
        String(id),
        "--repo",
        REPO,
        "--pattern",
        "backend-test-results-shard-*",
        "--dir",
        join(dir, String(id)),
      ]);
    const folders = chosen.map((id) => join(dir, String(id)));
    console.log(
      run(
        "uv",
        [
          "run",
          "--frozen",
          "--package",
          "fast-back",
          "python",
          "-m",
          "tests.sharding",
          ...folders,
        ],
        API
      ).trim()
    );
    console.log(`measured from ${chosen.length} run(s): ${chosen.join(", ")}`);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}

function main([command, flag, value]) {
  if (command === "status" && flag === undefined) return status();
  const limit = flag === "--runs" ? Number(value) : DEFAULT_RUNS;
  if (
    command === "refresh" &&
    (flag === undefined || flag === "--runs") &&
    Number.isInteger(limit) &&
    limit > 0
  )
    return refresh(limit);
  throw new Error(
    "Usage: refresh-shard-durations.mjs status | refresh [--runs <n>]"
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = EXIT_ERROR;
  }
}
