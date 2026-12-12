import assert from "node:assert/strict";
import test from "node:test";
import { countChecks, parseArgs, run, statusLine } from "./pr-status.mjs";

const HEAD = "abcdef1234567890abcdef1234567890abcdef12";
const ok = (stdout) => ({ status: 0, stdout });

function fakeGh(rollup, comments) {
  return (args) => {
    if (args[0] === "pr")
      return ok(JSON.stringify({ headRefOid: HEAD, mergeStateStatus: "CLEAN", state: "OPEN", statusCheckRollup: rollup }));
    return ok(comments);
  };
}

test("countChecks tallies pass, pending and fail", () => {
  const rollup = [
    { __typename: "CheckRun", conclusion: "SUCCESS", name: "a", status: "COMPLETED" },
    { __typename: "CheckRun", name: "b", status: "IN_PROGRESS" },
    { __typename: "CheckRun", conclusion: "FAILURE", name: "c", status: "COMPLETED" },
    { __typename: "CheckRun", conclusion: "SKIPPED", name: "d", status: "COMPLETED" },
  ];
  assert.deepEqual(countChecks(rollup), { fail: 1, pass: 1, pending: 1 });
});

test("statusLine prints state, head and check counts, and makes no comment call", () => {
  const calls = [];
  const gh = (args) => {
    calls.push(args[0]);
    return fakeGh([], "")(args);
  };
  const line = statusLine(gh, "o/r", "7");
  assert.equal(line, "#7 OPEN CLEAN abcdef1 pass=0 pending=0 fail=0");
  assert.deepEqual(calls, ["pr"]);
});

test("unreadable PR prints one line", () => {
  assert.equal(statusLine(() => ({ status: 1, stdout: "" }), "o/r", "9"), "#9 unreadable");
});

test("run prints one line per PR and rejects bad usage", () => {
  const lines = [];
  assert.equal(run(["1", "#2"], fakeGh([], ""), (l) => lines.push(l)), 0);
  assert.equal(lines.length, 2);
  assert.ok(parseArgs([]).error);
  assert.ok(parseArgs(["x"]).error);
});
