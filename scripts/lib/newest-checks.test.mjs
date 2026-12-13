import assert from "node:assert/strict";
import test from "node:test";
import { badness, idOf, newestChecks, startOf } from "./newest-checks.mjs";

const NOW = Date.parse("2026-12-11T12:00:00Z");
const OLD = "2026-12-11T08:00:00Z";
const NEW = "2026-12-11T08:05:00Z";
const run = (fields) => ({ name: "x", ...fields });
const pick = (list) => newestChecks(list, undefined, NOW);

test("the latest start time wins, whatever the list order", () => {
  const a = run({
    startedAt: OLD,
    tag: "old",
    status: "COMPLETED",
    conclusion: "SUCCESS",
  });
  const b = run({
    startedAt: NEW,
    tag: "new",
    status: "COMPLETED",
    conclusion: "FAILURE",
  });
  assert.equal(pick([a, b])[0].tag, "new");
  assert.equal(pick([b, a])[0].tag, "new");
});

test("a higher run id wins over a later start time", () => {
  const first = run({ id: 9, started_at: OLD });
  const second = run({ id: 3, started_at: NEW });
  assert.equal(pick([second, first])[0].id, 9);
  assert.equal(pick([first, second])[0].id, 9);
});

test("job ids come from a link or details url", () => {
  assert.equal(
    idOf({ link: "https://github.com/o/r/actions/runs/5/job/77" }),
    77
  );
  assert.equal(
    idOf({ detailsUrl: "https://github.com/o/r/actions/runs/5" }),
    5
  );
  assert.equal(idOf({ name: "x" }), null);
});

test("old success + newer queued run waits, in both orders", () => {
  const success = run({
    startedAt: OLD,
    status: "COMPLETED",
    conclusion: "SUCCESS",
  });
  for (const queued of [
    run({
      status: "QUEUED",
      conclusion: null,
      startedAt: "0001-01-01T00:00:00Z",
    }),
    run({ status: "QUEUED", conclusion: null }),
  ]) {
    assert.equal(badness(pick([success, queued])[0]), 2);
    assert.equal(badness(pick([queued, success])[0]), 2);
  }
});

test("missing data picks the worse outcome, never the later entry", () => {
  const pass = run({ bucket: "pass" });
  const fail = run({ bucket: "fail" });
  const pending = run({ bucket: "pending" });
  for (const [a, b, worst] of [
    [pass, fail, fail],
    [fail, pass, fail],
    [pass, pending, pending],
    [pending, pass, pending],
  ]) {
    assert.equal(pick([a, b])[0], worst);
  }
});

test("a zero or future start time is treated as missing", () => {
  assert.equal(startOf({ startedAt: "0001-01-01T00:00:00Z" }, NOW), null);
  assert.equal(startOf({ startedAt: "2026-12-12T12:00:00Z" }, NOW), null);
  assert.equal(startOf({ startedAt: OLD }, NOW), Date.parse(OLD));
  // A check app cannot pin its run as newest with a future time: its passing run
  // is missing-time, so the real failing run (worse) wins.
  const pinned = run({ bucket: "pass", startedAt: "2099-01-01T00:00:00Z" });
  const real = run({ bucket: "fail", startedAt: NEW });
  assert.equal(pick([real, pinned])[0], real);
  assert.equal(pick([pinned, real])[0], real);
});

test("the same name in two workflows is two checks", () => {
  const a = run({ workflow: "A", bucket: "fail", startedAt: OLD });
  const b = run({ workflow: "B", bucket: "pass", startedAt: NEW });
  assert.equal(pick([a, b]).length, 2);
  const roll = [
    run({
      workflowName: "A",
      status: "COMPLETED",
      conclusion: "FAILURE",
      startedAt: OLD,
    }),
    run({
      workflowName: "B",
      status: "COMPLETED",
      conclusion: "SUCCESS",
      startedAt: NEW,
    }),
  ];
  assert.equal(pick(roll).length, 2);
});

test("status contexts are keyed by their context", () => {
  const list = [
    { context: "review", state: "FAILURE", createdAt: OLD },
    { context: "review", state: "SUCCESS", createdAt: NEW },
  ];
  assert.equal(pick(list)[0].state, "SUCCESS");
});

test("first appearance keeps its place", () => {
  const list = [
    run({ name: "a", id: 1 }),
    run({ name: "b", id: 2 }),
    run({ name: "a", id: 3 }),
  ];
  assert.deepEqual(
    pick(list).map((c) => c.id),
    [3, 2]
  );
});
