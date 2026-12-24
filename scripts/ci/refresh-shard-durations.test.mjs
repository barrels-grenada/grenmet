import assert from "node:assert/strict";
import test from "node:test";
import { coverage, fullRuns } from "./refresh-shard-durations.mjs";

const reports = (count, expired = false) =>
  Array.from({ length: count }, (_, i) => ({
    expired,
    name: `backend-test-results-shard-${i + 1}`,
  }));

test("files without a measurement and measurements without a file are named", () => {
  assert.deepEqual(
    coverage(["tests/a/test_a.py", "tests/test_new.py"], {
      "tests/a/test_a.py": 3,
      "tests/test_gone.py": 1,
    }),
    {
      files: 2,
      gone: ["tests/test_gone.py"],
      unmeasured: ["tests/test_new.py"],
    }
  );
});

test("only runs with a live report for every shard are measured, newest first", () => {
  const artifacts = {
    1: [...reports(7), { expired: false, name: "backend-test-results-fuzz" }],
    2: reports(8),
    3: reports(8, true),
    4: reports(8),
    5: reports(8),
  };
  assert.deepEqual(
    fullRuns([1, 2, 3, 4, 5], (id) => artifacts[id], 2),
    [2, 4]
  );
});
