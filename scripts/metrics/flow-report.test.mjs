import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildReport,
  efficiencyText,
  flowEfficiency,
  formatReport,
  inWindow,
  isRealDay,
  issueDays,
  median,
  parseArgs,
  parseMergeLines,
  percentile,
  prTimings,
  releaseWaits,
  skippedReleaseDays,
  summarisePulls,
  windowBounds,
} from "./flow-report.mjs";

test("median and percentile", () => {
  assert.equal(median([]), null);
  assert.equal(median([5]), 5);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(percentile([1, 2, 3, 4, 5], 85), 4.4);
  assert.equal(percentile([10, 20], 100), 20);
});

test("window is Grenada days, start inclusive and end exclusive", () => {
  const b = windowBounds("2026-12-07", "2026-12-21");
  assert.equal(inWindow("2026-12-07T03:59:59Z", b), false);
  assert.equal(inWindow("2026-12-07T04:00:00Z", b), true);
  assert.equal(inWindow("2026-12-22T03:59:59Z", b), true);
  assert.equal(inWindow("2026-12-22T04:00:00Z", b), false);
});

test("branch exclusion keeps real task branches only", () => {
  const text = [
    "a\t2026-12-20T02:26:45Z\tMerge pull request #11 from barrels-grenada/fix/4491-floating-promises",
    "b\t2026-12-20T05:18:01Z\tMerge pull request #12 from barrels-grenada/dev",
    "c\t2026-12-20T05:57:09Z\tMerge pull request #13 from barrels-grenada/staging",
    "d\t2026-12-20T05:57:09Z\tMerge pull request #14 from barrels-grenada/release/v1.28.0",
    "e\t2026-12-20T05:57:09Z\tMerge pull request #15 from barrels-grenada/promote-staging-1",
    "f\t2026-12-20T05:57:09Z\tMerge pull request #16 from barrels-grenada/releases-page",
    "g\t2026-12-20T05:57:09Z\tFix something",
  ].join("\n");
  assert.deepEqual(
    parseMergeLines(text).map((p) => p.number),
    [11, 16]
  );
});

test("pull request timings use the earlier of creation and first commit", () => {
  const t = prTimings({
    createdAt: "2026-12-10T10:00:00Z",
    mergedAt: "2026-12-10T14:00:00Z",
    commits: [
      {
        authoredDate: "2026-12-10T08:00:00Z",
        committedDate: "2026-12-10T08:00:00Z",
      },
      {
        authoredDate: "2026-12-10T11:00:00Z",
        committedDate: "2026-12-10T12:00:00Z",
      },
    ],
  });
  assert.equal(t.startToMergeHours, 6);
  assert.equal(t.lastCommitToMergeHours, 2);
  assert.equal(t.workSpanHours, 4);
});

test("work span has a 15 minute floor", () => {
  const t = prTimings({
    createdAt: "2026-12-10T10:00:00Z",
    mergedAt: "2026-12-10T10:30:00Z",
    commits: [
      {
        authoredDate: "2026-12-10T10:05:00Z",
        committedDate: "2026-12-10T10:05:00Z",
      },
    ],
  });
  assert.equal(t.workSpanHours, 0.25);
});

test("pull requests outside the window and duplicates are dropped", () => {
  const b = windowBounds("2026-12-10", "2026-12-10");
  const pr = (number, mergedAt) => ({
    number,
    createdAt: "2026-12-10T05:00:00Z",
    mergedAt,
    commits: [],
  });
  const s = summarisePulls(
    [
      pr(1, "2026-12-10T12:00:00Z"),
      pr(1, "2026-12-10T12:00:00Z"),
      pr(2, "2026-12-12T12:00:00Z"),
    ],
    b
  );
  assert.equal(s.merged, 1);
  assert.equal(s.startToMerge.median, 7);
});

test("release waits and issue days", () => {
  assert.deepEqual(
    releaseWaits(
      [
        { mergedAt: "2026-12-19T00:00:00Z" },
        { mergedAt: "2026-12-20T00:00:00Z" },
      ],
      "2026-12-20T12:00:00Z"
    ),
    [36, 12]
  );
  const b = windowBounds("2026-12-10", "2026-12-12");
  const issues = [
    {
      createdAt: "2026-12-08T12:00:00Z",
      closedAt: "2026-12-10T12:00:00Z",
      stateReason: "COMPLETED",
    },
    {
      createdAt: "2026-12-08T12:00:00Z",
      closedAt: "2026-12-10T12:00:00Z",
      stateReason: "NOT_PLANNED",
    },
    {
      createdAt: "2026-12-01T12:00:00Z",
      closedAt: "2026-12-20T12:00:00Z",
      stateReason: "COMPLETED",
    },
  ];
  assert.deepEqual(issueDays(issues, b), [2]);
});

test("skipped release days are weekdays without a release", () => {
  // 2026-12-18 is a Friday; 19 and 20 are the weekend.
  assert.deepEqual(
    skippedReleaseDays("2026-12-17", "2026-12-21", ["2026-12-18T10:00:00Z"]),
    ["2026-12-17", "2026-12-21"]
  );
  // 02:00 UTC is the previous evening in Grenada.
  assert.deepEqual(
    skippedReleaseDays("2026-12-17", "2026-12-17", ["2026-12-18T02:00:00Z"]),
    []
  );
});

test("flow efficiency", () => {
  assert.equal(flowEfficiency(2, 1, 24), (2 / 48) * 100);
  assert.equal(flowEfficiency(0, 1, 0), (0.25 / 24) * 100);
  assert.equal(flowEfficiency(null, 1, 1), null);
});

test("parseArgs defaults to the last seven days and rejects bad input", () => {
  const a = parseArgs([], new Date("2026-12-21T15:00:00Z"));
  assert.deepEqual(
    [a.since, a.until, a.json],
    ["2026-12-15", "2026-12-21", false]
  );
  assert.equal(
    parseArgs(["--json", "--since", "2026-12-07", "--until", "2026-12-21"])
      .json,
    true
  );
  assert.throws(() => parseArgs(["--since", "yesterday"]));
  assert.throws(() =>
    parseArgs(["--since", "2026-12-22", "--until", "2026-12-21"])
  );
});

test("report builds and formats from fixtures", () => {
  const report = buildReport({
    since: "2026-12-14",
    until: "2026-12-15",
    pulls: [
      {
        number: 1,
        createdAt: "2026-12-14T14:00:00Z",
        mergedAt: "2026-12-14T18:00:00Z",
        commits: [
          {
            authoredDate: "2026-12-14T14:00:00Z",
            committedDate: "2026-12-14T16:00:00Z",
          },
        ],
      },
    ],
    releases: [{ tagName: "v1", publishedAt: "2026-12-15T14:00:00Z" }],
    shippedByTag: { v1: [{ number: 1, mergedAt: "2026-12-14T18:00:00Z" }] },
    issues: [
      {
        createdAt: "2026-12-13T14:00:00Z",
        closedAt: "2026-12-15T14:00:00Z",
        stateReason: "COMPLETED",
      },
    ],
  });
  assert.equal(report.releaseWait.median, 20);
  assert.deepEqual(report.skippedReleaseDays, ["2026-12-14"]);
  assert.equal(report.flowEfficiencyPercent, (2 / (48 + 20)) * 100);
  const text = formatReport(report);
  assert.ok(text.includes("proxy"));
  assert.ok(text.includes("v1"));
});

test("impossible dates, missing values and long windows are rejected", () => {
  assert.equal(isRealDay("2026-12-21"), true);
  assert.equal(isRealDay("2026-02-31"), false);
  assert.equal(isRealDay("2026-13-01"), false);
  assert.throws(() => parseArgs(["--since", "2026-02-31"]), {
    message: "Not a real date (use YYYY-MM-DD): 2026-02-31",
  });
  assert.throws(() => parseArgs(["--since"]), {
    message: "--since needs a date like YYYY-MM-DD",
  });
  assert.throws(() => parseArgs(["--since", "--json"]), {
    message: "--since needs a date like YYYY-MM-DD",
  });
  assert.throws(
    () => parseArgs(["--since", "2026-11-01", "--until", "2026-12-21"]),
    {
      message:
        "The window is 51 days; the most allowed is 31, to protect the shared GitHub quota.",
    }
  );
  assert.doesNotThrow(() =>
    parseArgs(["--since", "2026-11-21", "--until", "2026-12-21"])
  );
});

test("the current day is not a skipped release day", () => {
  assert.deepEqual(
    skippedReleaseDays("2026-12-21", "2026-12-22", [], "2026-12-22"),
    ["2026-12-21"]
  );
});

test("no release in the window gives no flow efficiency", () => {
  assert.equal(flowEfficiency(2, 1, null), null);
  const report = buildReport({
    since: "2026-12-14",
    until: "2026-12-15",
    pulls: [],
    releases: [],
    shippedByTag: {},
    issues: [],
    today: "2026-12-21",
  });
  assert.equal(efficiencyText(report), "not available (no release in window)");
  assert.ok(formatReport(report).includes("How to read this"));
});
