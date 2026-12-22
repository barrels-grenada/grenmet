// Pins the dependency review job (#2352): pinned SHAs, read-only token, a
// severity gate and a strong-copyleft licence deny list.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const raw = readFileSync(
  new URL("../../.github/workflows/dependency-review.yml", import.meta.url),
  "utf8"
);
// Comments never count: a commented-out setting must not satisfy a pin.
const workflow = raw
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("#"))
  .join("\n");

const USES = /^\s*-?\s*uses:\s*(\S+)/gmu;
const PINNED = /^[\w./-]+@[0-9a-f]{40}$/u;
const ACTION_REF =
  "actions/dependency-review-action@bbc44d14a204704ccc493733616cd1e93a0321ec";
const NO_TOKEN_SCOPES = /^permissions: \{\}$/mu;
const CONTENTS_READ = /^ {6}contents: read$/mu;
const ANY_WRITE = /:\s*["']?(?:write|write-all)["']?\s*$/mu;
const WRITE_ALL = /write-all/u;
const PR_INTO_DEV = /pull_request:\n {4}branches: \[dev\]/u;
const PR_TARGET = /pull_request_target/u;
const MERGE_QUEUE = /^ {2}merge_group:\n {4}types: \[checks_requested\]$/mu;
const SEVERITY = /^\s*fail-on-severity: high\s*$/mu;
const WARN_ONLY_TRUE = /warn-only:\s*["']?true/iu;
const LICENSE_CHECK_OFF = /license-check:\s*["']?false/iu;
const DENY_LINE = /^\s*deny-licenses:\s*(.+?)\s*$/mu;
const ALLOW_DEPS_LINE = /^\s*allow-dependencies-licenses:\s*(.+?)\s*$/mu;
const COMMA = /\s*,\s*/u;
const DENIED = [
  "AGPL-3.0-only",
  "AGPL-3.0-or-later",
  "GPL-2.0-only",
  "GPL-2.0-or-later",
  "GPL-3.0-only",
  "GPL-3.0-or-later",
  "SSPL-1.0",
];

const list = (re) =>
  (workflow.match(re)?.[1] ?? "").split(COMMA).filter(Boolean);

test("the licence action is pinned to the exact reviewed SHA", () => {
  const refs = [...workflow.matchAll(USES)].map((m) => m[1]);
  assert.ok(refs.includes(ACTION_REF));
  for (const ref of refs) {
    assert.match(ref, PINNED, ref);
  }
});

test("token is read-only and the trigger is pull_request into dev", () => {
  assert.match(workflow, NO_TOKEN_SCOPES);
  assert.match(workflow, CONTENTS_READ);
  assert.doesNotMatch(workflow, ANY_WRITE);
  assert.doesNotMatch(workflow, WRITE_ALL);
  assert.match(workflow, PR_INTO_DEV);
  assert.doesNotMatch(workflow, PR_TARGET);
});

test("it reports in the merge queue, so it can be a required check", () => {
  assert.match(workflow, MERGE_QUEUE);
});

test("the gate cannot be softened", () => {
  assert.match(workflow, SEVERITY);
  assert.doesNotMatch(workflow, WARN_ONLY_TRUE);
  assert.doesNotMatch(workflow, LICENSE_CHECK_OFF);
});

test("deny list is exactly the seven strong-copyleft SPDX ids", () => {
  assert.deepEqual(new Set(list(DENY_LINE)), new Set(DENIED));
  assert.equal(list(DENY_LINE).length, DENIED.length);
});

test("only pyphen is exempted from the licence check", () => {
  assert.deepEqual(list(ALLOW_DEPS_LINE), ["pkg:pypi/pyphen"]);
});
