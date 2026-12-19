// Alert decision for the nightly production contract sweep (#2927).
//
// One failed night is a blip (a deploy in flight, a network hiccup), so the
// production job opens its tracking issue only after THRESHOLD failed nights in
// a row, the same "two in a row" rule the probe runner uses. A failure while the
// issue is already open only adds a comment; a clean night closes it.
//
//   contract-alert.mjs   env: CODE, JOB_NAME, RUN_ID, GH_REPO, THRESHOLD (default 2)
//   writes `action` (hold|open|comment|close|none) and `streak` to GITHUB_OUTPUT
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const DEFAULT_THRESHOLD = 2;

/** Name of the sweep step in live-contract.yml; a guard test checks it exists there. */
export const SWEEP_STEP_NAME = "Run the production sweep";

/**
 * @param {object} input
 * @param {boolean} input.failed this run's sweep failed
 * @param {boolean} input.hasIssue the tracking issue is open
 * @param {string[]} input.previous conclusions of earlier runs of this job, newest first
 * @param {number} [input.threshold] consecutive failed nights that raise the alert
 * @returns {{ action: "hold" | "open" | "comment" | "close" | "none", streak: number }}
 */
export function decide({
  failed,
  hasIssue,
  previous,
  threshold = DEFAULT_THRESHOLD,
}) {
  if (!failed) {
    return { action: hasIssue ? "close" : "none", streak: 0 };
  }
  let streak = 1;
  // Cancelled and skipped runs say nothing about the API; only a real result counts.
  for (const conclusion of previous.filter(
    (c) => c === "success" || c === "failure"
  )) {
    if (conclusion !== "failure") break;
    streak += 1;
  }
  if (hasIssue) return { action: "comment", streak };
  return { action: streak >= threshold ? "open" : "hold", streak };
}

/**
 * A night's result: the sweep step's own conclusion, so a passed sweep followed
 * by a failed reporting call still counts as a pass. Falls back to the job
 * conclusion when the step is missing or has no conclusion.
 */
export function nightConclusion(job, sweepStepName = SWEEP_STEP_NAME) {
  const step = (job.steps ?? []).find((s) => s.name === sweepStepName);
  return step?.conclusion || job.conclusion;
}

/** Conclusions of the named job in earlier completed runs of this workflow, newest first. */
export function previousConclusions({
  runs,
  jobsByRun,
  jobName,
  currentRunId,
  sweepStepName = SWEEP_STEP_NAME,
}) {
  return runs
    .filter((run) => Number(run.id) < Number(currentRunId))
    .sort((a, b) => Number(b.id) - Number(a.id))
    .map((run) => {
      const job = (jobsByRun[run.id] ?? []).find((j) => j.name === jobName);
      return job ? nightConclusion(job, sweepStepName) : undefined;
    })
    .filter(Boolean);
}

/**
 * The run-history query. Only the nightly schedule on main counts as a night:
 * a manual dispatch or a branch run must not extend or break a streak (#3894).
 */
export function runsPath({ repo, threshold }) {
  return `repos/${repo}/actions/workflows/live-contract.yml/runs?status=completed&branch=main&event=schedule&per_page=${threshold + 3}`;
}

function gh(args) {
  return JSON.parse(execFileSync("gh", args, { encoding: "utf8" }));
}

function main() {
  const {
    CODE,
    JOB_NAME,
    RUN_ID,
    GH_REPO,
    EXISTING = "",
    THRESHOLD,
    GITHUB_OUTPUT,
  } = process.env;
  const threshold = Number(THRESHOLD) || DEFAULT_THRESHOLD;
  const failed = CODE !== "0";
  let previous = [];
  if (failed && !EXISTING) {
    const { workflow_runs: runs } = gh([
      "api",
      runsPath({ repo: GH_REPO, threshold }),
    ]);
    const jobsByRun = {};
    for (const run of runs.filter((r) => Number(r.id) < Number(RUN_ID))) {
      jobsByRun[run.id] = gh([
        "api",
        `repos/${GH_REPO}/actions/runs/${run.id}/jobs?per_page=20`,
      ]).jobs;
    }
    previous = previousConclusions({
      runs,
      jobsByRun,
      jobName: JOB_NAME,
      currentRunId: RUN_ID,
    });
  }
  const result = decide({
    failed,
    hasIssue: Boolean(EXISTING),
    previous,
    threshold,
  });
  console.log(
    `contract alert: ${result.action} (failed nights in a row: ${result.streak})`
  );
  if (GITHUB_OUTPUT)
    appendFileSync(
      GITHUB_OUTPUT,
      `action=${result.action}\nstreak=${result.streak}\n`
    );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
