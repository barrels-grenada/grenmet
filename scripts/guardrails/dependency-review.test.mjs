// Pins the dependency review job (#2352): pinned SHAs, read-only token, a
// severity gate and a strong-copyleft licence deny list.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const workflow = readFileSync(
  new URL("../../.github/workflows/dependency-review.yml", import.meta.url),
  "utf8"
);
const USES = /^\s*-?\s*uses:\s*(\S+)/gmu;
const PINNED = /^[\w./-]+@[0-9a-f]{40}$/u;
const NO_TOKEN_SCOPES = /^permissions: \{\}$/mu;
const CONTENTS_READ = /^ {6}contents: read$/mu;
const ANY_WRITE = /: write$/mu;
const PR_INTO_DEV = /pull_request:\n {4}branches: \[dev\]/u;
const SEVERITY = /fail-on-severity: high/u;
const DENY_LINE = /deny-licenses: (.+)/u;
const DENIED = [
  "GPL-2.0-only",
  "GPL-3.0-or-later",
  "AGPL-3.0-only",
  "SSPL-1.0",
];

test("every action is pinned to a full commit SHA", () => {
  const refs = [...workflow.matchAll(USES)].map((m) => m[1]);
  assert.ok(
    refs.some((r) => r.startsWith("actions/dependency-review-action@"))
  );
  for (const ref of refs) {
    assert.match(ref, PINNED, ref);
  }
});

test("token is read-only and runs on pull requests into dev", () => {
  assert.match(workflow, NO_TOKEN_SCOPES);
  assert.match(workflow, CONTENTS_READ);
  assert.doesNotMatch(workflow, ANY_WRITE);
  assert.match(workflow, PR_INTO_DEV);
});

test("fails on high severity and denies strong-copyleft licences", () => {
  assert.match(workflow, SEVERITY);
  const line = workflow.match(DENY_LINE)?.[1] ?? "";
  for (const id of DENIED) {
    assert.ok(line.includes(id), id);
  }
});
