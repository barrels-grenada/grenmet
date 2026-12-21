import assert from "node:assert/strict";
import test from "node:test";
import {
  checkCi,
  checkFiles,
  checkIncidents,
  checkNew,
  checkSmoke,
  latestPerName,
  notesPath,
  postPath,
  renderReport,
  run,
} from "./release-readiness.mjs";

const RE_NOTES = /v1-2-3\.mdx/u;
const RE_READY = /: READY/u;
const RE_NOT_READY = /NOT READY/u;
const RE_VERSION = /version/u;
const RE_SHA = /sha/u;
const RE_PAGE = /&page=(\d+)/u;
const RE_COULD_NOT = /could not read/u;
const RE_NOT_NEWER = /not newer/u;
const SHA = "a".repeat(40);
const OTHER = "b".repeat(40);
const GOOD_JOBS = [
  { name: "Smoke test staging", conclusion: "success" },
  { name: "Staging journeys", conclusion: "success" },
  { name: "Record staging-verified images", conclusion: "success" },
];

test("paths follow the blog and release-note naming", () => {
  assert.equal(postPath("v1.9.0"), "apps/web/commit/content/posts/v1-9-0.mdx");
  assert.equal(notesPath("v1.9.0"), "docs/releases/v1.9.0.md");
});

test("new commits are required", () => {
  assert.equal(checkNew({ ahead_by: 3 }, "v1.0.0").ok, true);
  assert.equal(checkNew({ ahead_by: 0 }, "v1.0.0").ok, false);
  assert.equal(checkNew(null, null).ok, false);
});

test("both release files must exist", () => {
  const both = new Set([postPath("v1.2.3"), notesPath("v1.2.3")]);
  assert.equal(checkFiles("v1.2.3", both).ok, true);
  const half = checkFiles("v1.2.3", new Set([notesPath("v1.2.3")]));
  assert.equal(half.ok, false);
  assert.match(half.detail, RE_NOTES);
});

test("CI needs at least one check and none red or pending", () => {
  assert.equal(checkCi([]).ok, false);
  assert.equal(
    checkCi([
      { name: "a", status: "completed", conclusion: "success" },
      { name: "b", status: "completed", conclusion: "skipped" },
    ]).ok,
    true
  );
  assert.equal(
    checkCi([{ name: "a", status: "in_progress", conclusion: null }]).ok,
    false
  );
  assert.equal(
    checkCi([{ name: "a", status: "completed", conclusion: "failure" }]).ok,
    false
  );
});

test("the smoke run must be for the exact sha and pass all three jobs", () => {
  const green = {
    displayTitle: `Staging Smoke ${SHA}`,
    event: "workflow_run",
    conclusion: "success",
    url: "u",
  };
  assert.equal(checkSmoke(SHA, [green], () => GOOD_JOBS).ok, true);
  assert.equal(checkSmoke(OTHER, [green], () => GOOD_JOBS).ok, false);
  const noJourneys = GOOD_JOBS.map((job) =>
    job.name === "Staging journeys" ? { ...job, conclusion: "skipped" } : job
  );
  assert.equal(checkSmoke(SHA, [green], () => noJourneys).ok, false);
  // The newest run for the sha decides, an older green one does not rescue it.
  const red = { ...green, conclusion: "failure" };
  assert.equal(checkSmoke(SHA, [red, green], () => GOOD_JOBS).ok, false);
  // A manual dispatch never counts, even when its title carries the sha.
  const manual = {
    ...green,
    displayTitle: `Staging Smoke manual ${SHA}`,
    event: "workflow_dispatch",
  };
  assert.equal(checkSmoke(SHA, [manual], () => GOOD_JOBS).ok, false);
  const spoof = { ...manual, displayTitle: `Staging Smoke ${SHA}` };
  assert.equal(checkSmoke(SHA, [spoof], () => GOOD_JOBS).ok, false);
});

test("an open incident blocks", () => {
  assert.equal(checkIncidents([]).ok, true);
  assert.equal(checkIncidents([{ number: 7 }]).ok, false);
});

test("the report says READY only when every check passes", () => {
  const pass = { name: "x", ok: true, detail: "d" };
  const fail = { name: "y", ok: false, detail: "d" };
  const args = { version: "v1.0.0", sha: SHA, tag: "v0.9.0" };
  assert.match(renderReport({ ...args, checks: [pass] }), RE_READY);
  assert.match(renderReport({ ...args, checks: [pass, fail] }), RE_NOT_READY);
});

test("run wires the gh calls and treats a missing file as not present", () => {
  const calls = [];
  const gh = (args) => {
    calls.push(args.join(" "));
    const text = args.join(" ");
    if (text.startsWith("release list")) return '[{"tagName":"v1.0.0"}]';
    if (text.includes("/compare/")) return '{"ahead_by":2}';
    if (text.includes("/contents/"))
      throw new Error("gh: Not Found (HTTP 404)");
    if (text.includes("/check-runs"))
      return '{"check_runs":[{"name":"a","status":"completed","conclusion":"success"}]}';
    if (text.startsWith("run list"))
      return `[{"databaseId":1,"displayTitle":"Staging Smoke ${SHA}","event":"workflow_run","conclusion":"success","url":"u"}]`;
    if (text.includes("/jobs")) return JSON.stringify({ jobs: GOOD_JOBS });
    if (text.startsWith("issue list")) return "[]";
    throw new Error(`unexpected ${text}`);
  };
  const { checks } = run({ version: "v1.0.1", sha: SHA, gh });
  assert.deepEqual(
    checks.map((check) => check.ok),
    [true, false, true, true, true]
  );
  assert.throws(() => run({ version: "1.0", sha: SHA, gh }), RE_VERSION);
  assert.throws(() => run({ version: "v1.0.1", sha: "abc", gh }), RE_SHA);
});

test("a re-run that went green replaces the failed attempt of the same name", () => {
  const runs = [
    { id: 1, name: "a", status: "completed", conclusion: "failure" },
    { id: 2, name: "a", status: "completed", conclusion: "success" },
  ];
  assert.equal(latestPerName(runs).length, 1);
  assert.equal(checkCi(runs).ok, true);
  assert.equal(checkCi([...runs].reverse()).ok, true);
  assert.equal(
    checkCi([
      { id: 3, name: "a", status: "completed", conclusion: "success" },
      { id: 4, name: "a", status: "completed", conclusion: "failure" },
    ]).ok,
    false
  );
});

function fakeGh({ checkRunPages, contents }) {
  return (args) => {
    const text = args.join(" ");
    if (text.startsWith("release list")) return '[{"tagName":"v1.0.0"}]';
    if (text.includes("/compare/")) return '{"ahead_by":2}';
    if (text.includes("/contents/")) return contents();
    if (text.includes("/check-runs")) {
      const page = Number(RE_PAGE.exec(text)[1]);
      return JSON.stringify({ check_runs: checkRunPages(page) });
    }
    if (text.startsWith("run list")) return "[]";
    if (text.startsWith("issue list")) return "[]";
    throw new Error(`unexpected ${text}`);
  };
}

test("check runs are read across every page and an API error fails closed", () => {
  const ok = (id) => ({
    id,
    name: `c${id}`,
    status: "completed",
    conclusion: "success",
  });
  const seen = [];
  const pages = (page) => {
    seen.push(page);
    if (page === 1) return Array.from({ length: 100 }, (_, i) => ok(i + 1));
    return [
      { id: 999, name: "late", status: "completed", conclusion: "failure" },
    ];
  };
  const { checks } = run({
    version: "v1.0.1",
    sha: SHA,
    gh: fakeGh({ checkRunPages: pages, contents: () => "{}" }),
  });
  assert.deepEqual(seen, [1, 2]);
  assert.equal(checks[2].ok, false, "a failure on page 2 is seen");
  assert.throws(
    () =>
      run({
        version: "v1.0.1",
        sha: SHA,
        gh: fakeGh({
          checkRunPages: () => [],
          contents: () => {
            throw new Error("HTTP 500 boom");
          },
        }),
      }),
    RE_COULD_NOT
  );
});

test("a version that is not newer than the latest release is refused", () => {
  const gh = fakeGh({ checkRunPages: () => [], contents: () => "{}" });
  assert.throws(() => run({ version: "v1.0.0", sha: SHA, gh }), RE_NOT_NEWER);
  assert.throws(() => run({ version: "v0.9.0", sha: SHA, gh }), RE_NOT_NEWER);
});
