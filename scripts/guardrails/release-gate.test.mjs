import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const read = (name) =>
  readFileSync(
    new URL(`../../.github/workflows/${name}`, import.meta.url),
    "utf8"
  );
const OVERRIDE_WORKFLOW = new URL(
  "../../.github/workflows/staging-verify-override.yml",
  import.meta.url
);
const smoke = read("staging-smoke.yml");
const pipeline = read("pipeline-staging.yml");
const ACTION_REF = /uses: ([^\s#]+)/gu;
const PINNED = /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/u;
const NEEDS_BOTH = /needs: \[resolve, smoke, journeys\]/u;
const PACKAGES_WRITE = /packages: write/u;
const LEGACY_CMD = /promote-images\.mjs verified-legacy/u;
const TRANSITION = /TRANSITION RELEASE ONLY/u;
const READ_ONLY = /permissions:\n {6}contents: read\n {4}steps:/u;
const ANY_WRITE = /: write/u;
const DEFAULT_WRITES = /pull-requests: write/u;
const NEXT_JOB = /\n {2}[\w-]+:\n/u;
const VERIFIED_CMD = /promote-images\.mjs verified(?!-)/u;
const NEW_TAG = /staging-journeys-verified-tree-/u;
const STAGING_SECRET = /secrets\.STAGING/u;

function job(source, name) {
  const start = source.indexOf(`\n  ${name}:\n`);
  assert.notEqual(start, -1, name);
  const rest = source.slice(start + 1);
  const next = rest.slice(1).search(NEXT_JOB);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

test("only the final staging-smoke job tags digests verified, after smoke and journeys", () => {
  const verify = job(smoke, "verify");
  assert.match(verify, NEEDS_BOTH);
  assert.match(verify, PACKAGES_WRITE);
  assert.match(verify, VERIFIED_CMD);
  assert.match(smoke, NEW_TAG);
  assert.doesNotMatch(verify, STAGING_SECRET);
  // The commit's own tests, which hold the staging secrets, never hold the tag.
  assert.doesNotMatch(job(smoke, "journeys"), PACKAGES_WRITE);
  assert.doesNotMatch(job(smoke, "smoke"), PACKAGES_WRITE);
  assert.doesNotMatch(smoke.split("\njobs:")[0], PACKAGES_WRITE);
});

test("the staging pipeline keeps only the transition marker, with the old tag", () => {
  // The new tag is written by staging-smoke.yml alone. mark-verified stays for the
  // transition release (main's staging-smoke has no verify job until it lands).
  const mark = job(pipeline, "mark-verified");
  assert.match(mark, LEGACY_CMD);
  assert.doesNotMatch(mark, VERIFIED_CMD);
  assert.match(pipeline, TRANSITION);
});

test("the journeys job runs staging code with read-only repository access", () => {
  const journeys = job(smoke, "journeys");
  assert.match(journeys, READ_ONLY);
  assert.doesNotMatch(journeys, ANY_WRITE);
  // The workflow default still lets the report steps comment, so the job
  // permission block is what keeps the staging code from doing so.
  assert.match(smoke.split("\njobs:")[0], DEFAULT_WRITES);
});

test("the gate workflow pins every action by full SHA and the override stays off", () => {
  for (const [, ref] of smoke.matchAll(ACTION_REF))
    assert.match(ref, PINNED, ref);
  // Owner decision, 9 Dec 2026: no override while agents use the owner's
  // login, so nobody can independently approve it. Revisit with a second
  // trusted reviewer (it would create its environment unprotected otherwise).
  assert.equal(existsSync(OVERRIDE_WORKFLOW), false);
});
