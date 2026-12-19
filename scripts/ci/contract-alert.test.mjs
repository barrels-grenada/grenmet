import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  decide,
  nightConclusion,
  previousConclusions,
  runsPath,
  SWEEP_STEP_NAME,
} from "./contract-alert.mjs";

const PRODUCTION_JOB_NAME = /\n {2}production:\n {4}name: (.+)\n/u;
const ALERT_JOB_NAME = /JOB_NAME: (.+)\n/u;

test("a clean night closes an open issue and otherwise does nothing", () => {
  assert.equal(
    decide({ failed: false, hasIssue: true, previous: ["failure"] }).action,
    "close"
  );
  assert.equal(
    decide({ failed: false, hasIssue: false, previous: [] }).action,
    "none"
  );
});

test("one failed night is held, not alerted", () => {
  assert.deepEqual(
    decide({ failed: true, hasIssue: false, previous: ["success", "failure"] }),
    {
      action: "hold",
      streak: 1,
    }
  );
});

test("two failed nights in a row open the issue", () => {
  assert.deepEqual(
    decide({ failed: true, hasIssue: false, previous: ["failure", "success"] }),
    {
      action: "open",
      streak: 2,
    }
  );
});

test("a success between failures resets the streak", () => {
  assert.equal(
    decide({
      failed: true,
      hasIssue: false,
      previous: ["success", "failure", "failure"],
    }).action,
    "hold"
  );
});

test("cancelled and skipped runs are ignored", () => {
  const previous = ["cancelled", "skipped", "failure"];
  assert.equal(
    decide({ failed: true, hasIssue: false, previous }).action,
    "open"
  );
});

test("the threshold is configurable", () => {
  const previous = ["failure", "failure"];
  assert.equal(
    decide({ failed: true, hasIssue: false, previous, threshold: 4 }).action,
    "hold"
  );
  assert.equal(
    decide({ failed: true, hasIssue: false, previous, threshold: 3 }).action,
    "open"
  );
});

test("a failure with the issue already open only comments", () => {
  assert.equal(
    decide({ failed: true, hasIssue: true, previous: [] }).action,
    "comment"
  );
});

test("previousConclusions keeps earlier runs of the named job, newest first", () => {
  const runs = [{ id: 3 }, { id: 5 }, { id: 4 }, { id: 9 }];
  const job = (name, conclusion) => [
    { name: "other", conclusion: "failure" },
    { name, conclusion },
  ];
  const jobsByRun = {
    3: job("prod", "success"),
    4: job("prod", "failure"),
    5: [{ name: "other", conclusion: "failure" }],
    9: job("prod", "failure"),
  };
  assert.deepEqual(
    previousConclusions({ runs, jobsByRun, jobName: "prod", currentRunId: 9 }),
    ["failure", "success"]
  );
});

test("the run history counts only scheduled runs on main", () => {
  const path = runsPath({ repo: "o/r", threshold: 2 });
  assert.ok(path.includes("&branch=main&"), path);
  assert.ok(path.includes("&event=schedule&"), path);
  assert.ok(path.endsWith("per_page=5"), path);
});

test("the workflow names the production job exactly as the alert looks it up", () => {
  const workflow = readFileSync(
    new URL("../../.github/workflows/live-contract.yml", import.meta.url),
    "utf8"
  );
  const job = PRODUCTION_JOB_NAME.exec(workflow)?.[1];
  const alertName = ALERT_JOB_NAME.exec(workflow)?.[1];
  assert.ok(job, "the production job has a name");
  assert.equal(
    alertName?.trim(),
    job.trim(),
    "JOB_NAME must equal the production job name, or the streak silently breaks"
  );
});

test("a passed sweep with a failed reporting step counts as a pass", () => {
  const job = {
    name: "prod",
    conclusion: "failure",
    steps: [
      { name: SWEEP_STEP_NAME, conclusion: "success" },
      { name: "Report the result", conclusion: "failure" },
    ],
  };
  assert.equal(nightConclusion(job), "success");
});

test("a failed sweep step counts as a fail", () => {
  const job = {
    name: "prod",
    conclusion: "failure",
    steps: [{ name: SWEEP_STEP_NAME, conclusion: "failure" }],
  };
  assert.equal(nightConclusion(job), "failure");
});

test("a missing sweep step falls back to the job conclusion", () => {
  assert.equal(
    nightConclusion({ name: "prod", conclusion: "failure", steps: [] }),
    "failure"
  );
  assert.equal(
    nightConclusion({ name: "prod", conclusion: "success" }),
    "success"
  );
});

test("previousConclusions reads the sweep step of each earlier run", () => {
  const jobsByRun = {
    1: [
      {
        name: "prod",
        conclusion: "failure",
        steps: [{ name: SWEEP_STEP_NAME, conclusion: "success" }],
      },
    ],
  };
  assert.deepEqual(
    previousConclusions({
      runs: [{ id: 1 }],
      jobsByRun,
      jobName: "prod",
      currentRunId: 2,
    }),
    ["success"]
  );
});

test("the workflow has a step named as the alert reads it", () => {
  const workflow = readFileSync(
    new URL("../../.github/workflows/live-contract.yml", import.meta.url),
    "utf8"
  );
  assert.ok(
    workflow.includes(`- name: ${SWEEP_STEP_NAME}\n`),
    "SWEEP_STEP_NAME must match a step in live-contract.yml"
  );
});
