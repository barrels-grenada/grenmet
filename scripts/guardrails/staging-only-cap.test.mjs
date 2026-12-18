// Tests for the @staging-only cap of scripts/testing/check-browser-tests.mjs
// (#4367): the count, the ratchet and the repository check, run by `test:guardrails`.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  countStagingOnly,
  currentStagingOnly,
  readStagingOnlyCap,
  stagingOnlyProblems,
} from "../testing/check-browser-tests.mjs";

const OVER_CAP = /6 @staging-only tags, the cap is 5/u;
const STALE_CAP = /the cap still says 5/u;
const RAISED_CAP = /rose from 5 to 6/u;
const NO_CAP = /no "stagingOnly" cap/u;
const SPEC = "tests/staging/example.spec.ts";
const TAGGED = 'test.describe("x", { tag: ["@staging-only"] }, () => {});\n';

test("countStagingOnly counts tags in a tests/staging spec only", () => {
  assert.equal(countStagingOnly(SPEC, TAGGED + TAGGED), 2);
  assert.equal(countStagingOnly("apps/web/a/e2e/a.spec.ts", TAGGED), 0);
  assert.equal(countStagingOnly("tests/staging/staging.ts", TAGGED), 0);
});

test("countStagingOnly ignores comments and longer tag names", () => {
  assert.equal(countStagingOnly(SPEC, "// @staging-only reason\n"), 0);
  assert.equal(countStagingOnly(SPEC, '"@staging-only-later"'), 0);
});

test("stagingOnlyProblems passes when the count matches the cap", () => {
  assert.deepEqual(stagingOnlyProblems(5, 5, 5), []);
  assert.deepEqual(stagingOnlyProblems(5, 5, null), []);
});

test("stagingOnlyProblems fails above the cap", () => {
  const lines = stagingOnlyProblems(6, 5, 5);
  assert.equal(lines.length, 1);
  assert.match(lines[0], OVER_CAP);
});

test("stagingOnlyProblems asks to lower a stale cap", () => {
  const lines = stagingOnlyProblems(4, 5, 5);
  assert.equal(lines.length, 1);
  assert.match(lines[0], STALE_CAP);
});

test("stagingOnlyProblems fails a cap raised against the merge-base", () => {
  const lines = stagingOnlyProblems(6, 6, 5);
  assert.equal(lines.length, 1);
  assert.match(lines[0], RAISED_CAP);
});

test("stagingOnlyProblems reports a missing cap", () => {
  const lines = stagingOnlyProblems(3, null, null);
  assert.equal(lines.length, 1);
  assert.match(lines[0], NO_CAP);
});

test("readStagingOnlyCap reads an integer cap and null otherwise", () => {
  const dir = mkdtempSync(join(tmpdir(), "staging-cap-"));
  const withCap = join(dir, "with.json");
  const without = join(dir, "without.json");
  writeFileSync(withCap, JSON.stringify({ files: {}, stagingOnly: 7 }));
  writeFileSync(without, JSON.stringify({ files: {} }));
  assert.equal(readStagingOnlyCap(withCap), 7);
  assert.equal(readStagingOnlyCap(without), null);
});

test("the repository's @staging-only tags match the committed cap", () => {
  assert.deepEqual(
    stagingOnlyProblems(currentStagingOnly(), readStagingOnlyCap(), null),
    []
  );
});
