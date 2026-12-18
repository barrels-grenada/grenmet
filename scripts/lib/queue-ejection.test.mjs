import assert from "node:assert/strict";
import test from "node:test";
import {
  describeEjection,
  failedGroupRun,
  latestEjection,
  readEjection,
} from "./queue-ejection.mjs";

const ev = (event, at, extra = {}) => ({ created_at: at, event, ...extra });
const REMOVED = ev("removed_from_merge_queue", "2026-12-18T09:00:00Z");
const ADDED = ev("added_to_merge_queue", "2026-12-18T08:00:00Z");
const RUN = {
  conclusion: "failure",
  created_at: "2026-12-18T08:50:00Z",
  event: "merge_group",
  head_branch: "gh-readonly-queue/dev/pr-5-abc",
  html_url: "https://github.com/o/r/actions/runs/42",
  id: 42,
  name: "CI",
};

test("only a removal that is the newest queue event counts", () => {
  assert.ok(latestEjection([ADDED, REMOVED]));
  assert.equal(
    latestEjection([
      REMOVED,
      ev("added_to_merge_queue", "2026-12-18T09:10:00Z"),
    ]),
    null
  );
  assert.equal(latestEjection([ADDED]), null);
  assert.equal(latestEjection([]), null);
});

test("a commit or force-push after the removal answers it", () => {
  assert.equal(
    latestEjection([
      REMOVED,
      { committer: { date: "2026-12-18T09:30:00Z" }, event: "committed" },
    ]),
    null
  );
  assert.equal(
    latestEjection([
      REMOVED,
      ev("head_ref_force_pushed", "2026-12-18T09:30:00Z"),
    ]),
    null
  );
  assert.ok(
    latestEjection([
      { committer: { date: "2026-12-18T07:00:00Z" }, event: "committed" },
      REMOVED,
    ])
  );
});

test("the failed group run is the newest failed merge_group run on this PR's queue branch", () => {
  const newer = { ...RUN, created_at: "2026-12-18T08:55:00Z", id: 43 };
  const other = {
    ...RUN,
    head_branch: "gh-readonly-queue/dev/pr-50-abc",
    id: 44,
  };
  const pushRun = { ...RUN, event: "push", id: 45 };
  assert.equal(failedGroupRun([RUN, newer, other, pushRun], 5).id, 43);
  assert.equal(failedGroupRun([other], 5), null);
});

function gh(responses) {
  return (args) => {
    const key = Object.keys(responses).find((k) => args.join(" ").includes(k));
    return key === undefined
      ? { status: 1, stderr: "nope", stdout: "" }
      : { status: 0, stderr: "", stdout: JSON.stringify(responses[key]) };
  };
}

test("readEjection names the run and its failed jobs", () => {
  const result = readEjection(
    gh({
      "/timeline": [[ADDED, REMOVED]],
      "/runs/42/jobs": {
        jobs: [
          { conclusion: "success", name: "lint" },
          { conclusion: "failure", name: "Alembic heads" },
        ],
      },
      "/actions/runs?": { workflow_runs: [RUN] },
    }),
    "o/r",
    5
  );
  assert.deepEqual(result.jobs, ["Alembic heads"]);
  assert.equal(result.run.id, 42);
  const line = describeEjection(result);
  assert.ok(line.includes("actions/runs/42") && line.includes("Alembic heads"));
});

test("an ejection with no listed run still says so; unreadable GitHub is not an ejection", () => {
  const none = readEjection(
    gh({ "/timeline": [[REMOVED]], "/actions/runs?": { workflow_runs: [] } }),
    "o/r",
    5
  );
  assert.equal(none.run, null);
  assert.ok(describeEjection(none).includes("no failed merge-group run found"));
  assert.equal(readEjection(gh({}), "o/r", 5), null);
});
