import assert from "node:assert/strict";
import test from "node:test";
import { changedPaths } from "./changed-paths.mjs";

test("a merge group is diffed from its base to its head, like a dev push", () => {
  const calls = [];
  const paths = changedPaths(
    { merge_group: { base_sha: "aaa111", head_sha: "bbb222" } },
    (args) => {
      calls.push(args);
      return "a.txt\0b.txt\0";
    }
  );
  assert.deepEqual(paths, ["a.txt", "b.txt"]);
  assert.deepEqual(calls[0].slice(-2), ["aaa111", "bbb222"]);
});

test("a push still uses before and after", () => {
  const calls = [];
  changedPaths({ before: "c1", after: "d2" }, (args) => {
    calls.push(args);
    return "";
  });
  assert.deepEqual(calls[0].slice(-2), ["c1", "d2"]);
});
