import assert from "node:assert/strict";
import test from "node:test";
import { decide, previousConclusions } from "./contract-alert.mjs";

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
