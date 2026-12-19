import assert from "node:assert/strict";
import test from "node:test";
import { composeScorecard, daysSince, trimFlow } from "./factory-scorecard.mjs";
import {
  buildScorecard,
  cleanError,
  defaultWindow,
  devPushFailures,
  firstTryCi,
  median,
  openAtEnd,
  parseArgs,
  queueHealth,
  renderMarkdown,
  reviewCoverage,
  reworkStats,
  windowBounds,
} from "./flow-ci.mjs";

const REPO_ERROR_RE = /--repo/u;
const NOT_UNKNOWN_RE = /NaN|undefined/u;
const CI_UNKNOWN_RE = /First-try CI pass rate \| unknown/u;
const OPEN_UNKNOWN_RE = /Open PRs at window end \| unknown/u;
const FLOW_SECTION_RE = /#### Flow\n\n```text\nok\n```/u;
const FAILED_RE = /unknown \(command failed\)/u;

const run = (name, conclusion, createdAt, extra = {}) => ({
  name,
  status: "completed",
  conclusion,
  createdAt,
  ...extra,
});

test("default window is the last full ISO week", () => {
  // Saturday 2026-12-19: the week before the running one
  assert.deepEqual(defaultWindow(new Date("2026-12-19T10:00:00Z")), {
    since: "2026-12-07",
    until: "2026-12-13",
  });
  // Monday starts a new week; the one that just ended is reported
  assert.deepEqual(defaultWindow(new Date("2026-12-21T00:00:00Z")), {
    since: "2026-12-14",
    until: "2026-12-20",
  });
  // Sunday still belongs to the running week
  assert.deepEqual(defaultWindow(new Date("2026-12-20T23:59:00Z")), {
    since: "2026-12-07",
    until: "2026-12-13",
  });
});

test("parseArgs applies defaults and rejects bad input", () => {
  const opts = parseArgs([], new Date("2026-12-19T00:00:00Z"));
  assert.equal(opts.repo, "barrels-grenada/grenmet");
  assert.equal(opts.format, "md");
  assert.throws(() => parseArgs(["--since", "2026-12-14", "--until", "x"]));
  assert.throws(() => parseArgs(["--format", "xml"]));
  assert.throws(() => parseArgs(["--since"]));
  assert.throws(() =>
    parseArgs(["--since", "2026-12-20", "--until", "2026-12-14"])
  );
  assert.equal(
    windowBounds({ since: "2026-12-14", until: "2026-12-14" }).end,
    "2026-12-14T23:59:59.999Z"
  );
});

test("median handles odd, even and empty", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(median([]), null);
  assert.equal(median(undefined), null);
});

test("first-try CI uses the first completed CI run and first attempt", () => {
  const prs = [
    { firstCommitOid: "a" },
    { firstCommitOid: "b" },
    { firstCommitOid: "c" },
    { firstCommitOid: "d" },
  ];
  const runsByOid = {
    a: [
      run("CI", "failure", "2026-12-14T02:00:00Z"),
      run("CI", "success", "2026-12-14T03:00:00Z"),
    ],
    b: [run("CI", "success", "2026-12-14T02:00:00Z")],
    // a re-run overwrote the conclusion; the first attempt failed
    c: [
      run("CI", "success", "2026-12-14T02:00:00Z", {
        firstAttemptConclusion: "failure",
      }),
    ],
    d: [run("Other", "success", "2026-12-14T02:00:00Z")],
  };
  assert.deepEqual(firstTryCi(prs, runsByOid), {
    evaluated: 3,
    passed: 1,
    rate: 1 / 3,
    notEvaluated: 1,
  });
});

test("first-try CI is unknown without data", () => {
  assert.equal(firstTryCi(null, null).rate, null);
  assert.equal(firstTryCi([], {}).rate, null);
});

test("queue health counts runs and removals by reason", () => {
  const out = queueHealth(
    [
      run("CI", "success", "x"),
      run("CI", "failure", "x"),
      run("CI", "failure", "x"),
      run("Other", "failure", "x"),
    ],
    [
      { reason: "merge_conflict" },
      { reason: "merge_conflict" },
      { reason: "merged" },
      {},
    ]
  );
  assert.equal(out.runsSuccess, 1);
  assert.equal(out.runsFailure, 2);
  assert.equal(out.removed, 3);
  assert.deepEqual(out.removedByReason, { merge_conflict: 2, UNKNOWN: 1 });
  assert.equal(queueHealth(null, null).removed, null);
});

test("review coverage counts the clean Security review line", () => {
  const prs = [
    { body: "x\nSecurity review: no open findings (a, abc)\n" },
    { body: "Security review: findings open" },
    { body: null },
  ];
  assert.deepEqual(reviewCoverage(prs), {
    withSecurityReview: 1,
    total: 3,
    coverage: 1 / 3,
  });
  assert.equal(reviewCoverage(undefined).coverage, null);
  assert.equal(reviewCoverage([]).coverage, null);
});

test("rework needs more than one commit after ready", () => {
  const prs = [
    {
      createdAt: "2026-12-14T00:00:00Z",
      commitDates: ["2026-12-13T00:00:00Z", "2026-12-14T01:00:00Z"],
    },
    {
      createdAt: "2026-12-14T00:00:00Z",
      readyAt: "2026-12-14T05:00:00Z",
      commitDates: ["2026-12-14T06:00:00Z", "2026-12-14T07:00:00Z"],
    },
    { createdAt: "bad", commitDates: ["2026-12-14T06:00:00Z"] },
  ];
  assert.deepEqual(reworkStats(prs), { reworked: 1, total: 3, rate: 1 / 3 });
  assert.equal(reworkStats(null).rate, null);
});

test("dev push failures and open counts", () => {
  assert.equal(
    devPushFailures([
      run("CI", "failure", "x"),
      run("CI", "success", "x"),
      run("Other", "failure", "x"),
    ]),
    1
  );
  assert.equal(devPushFailures(null), null);
  assert.equal(openAtEnd(10, 4), 6);
  assert.equal(openAtEnd(null, 4), null);
});

test("empty data renders unknown and never throws", () => {
  const card = buildScorecard({
    window: { since: "2026-12-14", until: "2026-12-20" },
    data: {},
  });
  const md = renderMarkdown(card);
  assert.match(md, CI_UNKNOWN_RE);
  assert.match(md, OPEN_UNKNOWN_RE);
  assert.doesNotMatch(md, NOT_UNKNOWN_RE);
});

test("trimFlow drops the per-change list", () => {
  assert.equal(trimFlow("a\nb\n\nChanges (x):\n  c"), "a\nb\n");
  assert.equal(trimFlow("a"), "a");
  assert.equal(trimFlow(null), null);
});

test("wrapper composes sections and reports failed commands", () => {
  assert.equal(daysSince("2026-12-14", new Date("2026-12-19T00:00:00Z")), 5);
  assert.equal(daysSince("2026-12-30", new Date("2026-12-19T00:00:00Z")), 1);
  assert.equal(daysSince("nope"), null);
  const md = composeScorecard({
    window: { since: "a", until: "b" },
    parts: [
      { title: "Flow", text: "ok" },
      { title: "Delivery", text: null },
    ],
  });
  assert.match(md, FLOW_SECTION_RE);
  assert.match(md, FAILED_RE);
});

test("cleanError drops the command line, redacts and caps", () => {
  const fake = `ghp_${"a".repeat(20)}`;
  const err = new Error(
    `Command failed: gh api repos/o/r -H "Authorization: token ${fake}"\nHTTP 500\u0007 Bearer abc.def ${"x".repeat(400)}`
  );
  const out = cleanError(err);
  for (const leak of [
    "Command failed",
    "gh api",
    "ghp_",
    "abc.def",
    "\u0007",
  ]) {
    assert.equal(out.includes(leak), false, leak);
  }
  assert.ok(out.startsWith("HTTP 500"));
  assert.ok(out.length <= 300);
  assert.equal(cleanError(""), "unknown error");
});

test("parseArgs rejects a malformed --repo", () => {
  for (const repo of ["x", "a/b/c", "a b/c", "a/b;rm", "--evil/x y"]) {
    assert.throws(() => parseArgs(["--repo", repo]), REPO_ERROR_RE);
  }
  assert.equal(
    parseArgs(["--repo", "o.w-n_1/re.po-2"]).repo,
    "o.w-n_1/re.po-2"
  );
});
