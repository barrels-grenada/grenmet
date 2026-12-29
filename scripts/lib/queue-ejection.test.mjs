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

test("an ejection with no listed run still says so; an unreadable timeline says that it was not read", () => {
  const none = readEjection(
    gh({ "/timeline": [[REMOVED]], "/actions/runs?": { workflow_runs: [] } }),
    "o/r",
    5
  );
  assert.equal(none.run, null);
  assert.ok(describeEjection(none).includes("no failed merge-group run found"));
  assert.deepEqual(readEjection(gh({}), "o/r", 5), { unread: true });
});

const BY_QUEUE = { actor: { login: "github-merge-queue[bot]" } };
const GROUP = {
  ...RUN,
  created_at: "2026-12-18T08:01:00Z",
  head_sha: "a".repeat(40),
  status: "completed",
};
const failed = (name, ...steps) => ({
  conclusion: "failure",
  name,
  steps: [
    { conclusion: "success", name: "Checkout code" },
    ...steps.map((step) => ({ conclusion: "failure", name: step })),
  ],
});
const CUT = {
  conclusion: "cancelled",
  id: 9,
  name: "TypeScript Tests",
  steps: [{ conclusion: "cancelled", name: "Run tests" }],
};
const OVER_TIME = [
  { message: "The job has exceeded the maximum execution time of 15m0s" },
];
const GATE = failed("Build Web Apps", "Verify checks and selected images");
const SCHEMAS = failed("API Tests", "Fetch the pinned IWXXM schemas");
const TESTS = failed("API Tests", "Run tests with coverage");

function retryOf({
  jobs = [SCHEMAS, GATE],
  notes = OVER_TIME,
  removed = { ...REMOVED, ...BY_QUEUE },
  before = [],
  runs = [GROUP],
  total,
} = {}) {
  return readEjection(
    gh({
      "/timeline": [[...before, ADDED, removed]],
      "/check-runs/9/annotations": notes,
      "/runs/42/jobs": { jobs },
      "/actions/runs?": {
        total_count: total ?? runs.length,
        workflow_runs: runs,
      },
    }),
    "o/r",
    5
  ).retry;
}

test("a head the queue dropped for a network fault or a time limit may go in once more", () => {
  assert.equal(retryOf(), true);
  assert.equal(retryOf({ jobs: [CUT, GATE] }), true);
  // A cut-off job gives the run the conclusion "cancelled", not "failure".
  assert.equal(
    retryOf({ jobs: [CUT], runs: [{ ...GROUP, conclusion: "cancelled" }] }),
    true
  );
});

test("any sign of the change itself keeps the head out", () => {
  assert.equal(retryOf({ jobs: [TESTS, GATE] }), false);
  assert.equal(retryOf({ jobs: [SCHEMAS, TESTS] }), false);
  assert.equal(
    retryOf({
      jobs: [failed("API", "Fetch the pinned IWXXM schemas", "Run tests")],
    }),
    false
  );
  assert.equal(
    retryOf({ jobs: [failed("Install", "Install dependencies")] }),
    false
  );
  assert.equal(
    retryOf({ jobs: [{ conclusion: "failure", name: "x" }] }),
    false
  );
  assert.equal(
    retryOf({ jobs: [GATE] }),
    false,
    "a gate alone explains nothing"
  );
});

test("only once per head, and never after a removal by hand", () => {
  const first = ev("removed_from_merge_queue", "2026-12-18T07:30:00Z");
  const push = {
    committer: { date: "2026-12-18T07:40:00Z" },
    event: "committed",
  };
  assert.equal(retryOf({ before: [first] }), false);
  assert.equal(
    retryOf({ before: [first, push] }),
    true,
    "a new head counts anew"
  );
  assert.equal(
    retryOf({ removed: { ...REMOVED, actor: { login: "someone" } } }),
    false
  );
});

test("an unfinished, missing or cut list of runs is no permission", () => {
  const running = { ...GROUP, conclusion: null, id: 43, status: "in_progress" };
  assert.equal(retryOf({ runs: [GROUP, running] }), false);
  assert.equal(retryOf({ runs: [] }), false);
  assert.equal(retryOf({ total: 101 }), false);
  const early = { ...GROUP, created_at: "2026-12-18T07:00:00Z" };
  assert.equal(retryOf({ runs: [early] }), false, "an older queue visit");
});

test("only the newest group of the visit is judged", () => {
  const older = {
    ...GROUP,
    created_at: "2026-12-18T08:00:30Z",
    head_sha: "b".repeat(40),
    status: "in_progress",
  };
  assert.equal(retryOf({ runs: [older, GROUP] }), true);
});

test("a run that somebody stopped, or a test that had failed, is no time limit", () => {
  const stopped = [{ message: "The operation was canceled." }];
  assert.equal(retryOf({ jobs: [CUT, GATE], notes: stopped }), false);
  // A job stopped because another one lost the network explains nothing itself.
  assert.equal(retryOf({ jobs: [SCHEMAS, CUT], notes: stopped }), true);
  const steps = [...CUT.steps, { conclusion: "failure", name: "Run tests" }];
  assert.equal(retryOf({ jobs: [{ ...CUT, steps }, GATE] }), false);
});

test("a commit dated in the future does not answer a removal", () => {
  const future = { committer: { date: "2030-01-01T00:00:00Z" } };
  const events = [ADDED, REMOVED, { ...future, event: "committed" }];
  assert.ok(latestEjection(events, Date.parse("2026-12-18T10:00:00Z")));
});
