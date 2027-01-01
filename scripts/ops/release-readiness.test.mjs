import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { quarantinedSources } from "../../tests/staging/journey-policy.ts";
import SafeListReporter from "../../tests/staging/safe-list-reporter.ts";
import { QUARANTINE_GREP_SOURCE } from "../testing/check-browser-tests.mjs";
import {
  checkCi,
  checkFiles,
  checkIncidents,
  checkJourneySkips,
  checkNew,
  checkParked,
  checkSmoke,
  grenadaDate,
  latestPerCheck,
  notesPath,
  parkedAt,
  parseJourneysLog,
  postPath,
  renderReport,
  run,
} from "./release-readiness.mjs";

const RE_ONE_DEPLOY = /^1 not green: Deploy staging \(failure\)$/u;
const RE_NOTES = /v1-2-3\.mdx/u;
const RE_READY = /: READY/u;
const RE_NOT_READY = /NOT READY/u;
const RE_VERSION = /version/u;
const RE_SHA = /sha/u;
const RE_PAGE = /&page=(\d+)/u;
const RE_COULD_NOT = /could not read/u;
const RE_NOT_NEWER = /not newer/u;
const RE_LINE_BREAK = /[\n\r\u2028]/u;
const SHA = "a".repeat(40);
const OTHER = "b".repeat(40);
const GOOD_JOBS = [
  { name: "Smoke test staging", status: "completed", conclusion: "success" },
  { name: "Staging journeys", status: "completed", conclusion: "success" },
  {
    name: "Record staging-verified images",
    status: "completed",
    conclusion: "success",
  },
];
GOOD_JOBS[1].id = 42;

const TODAY = "2026-12-22";
const RE_LIST_PATH = /accepted-journey-skips\.json\?ref=/u;
/** A `gh api .../contents` answer holding `list`. */
const contentsOf = (list) =>
  JSON.stringify({
    content: Buffer.from(JSON.stringify(list)).toString("base64"),
  });
const ADMIN =
  "signed-in > admin-audit.signed-in.spec.ts > Admin console, audit > an admin opens the audit log";
const CAP =
  "signed-in > cap-warning-cycle.signed-in.spec.ts > CAP desk, warning cycle > an Exercise warning";
const PUBLIC_PASS =
  "ok [desktop] desktop > public.spec.ts > public weather site > renders";
const entry = (journey, extra = {}) => ({
  journey,
  issue: 4343,
  reviewBy: "2027-01-31",
  ...extra,
});

/** A journeys job log as `gh run view --log` prints it. */
function journeysLog(
  skipped,
  { missing = [], end = "run passed", counts, pass = PUBLIC_PASS } = {}
) {
  const count = new Set([...skipped, ...missing]).size;
  const line =
    counts === undefined
      ? `journey counts: passed 1, skipped ${count}, total ${count + 1}`
      : counts;
  const block = missing.length
    ? [
        `Journeys skipped for a missing secret: ${missing.length}`,
        `  STAGING_ADMIN_EMAIL / STAGING_ADMIN_PASSWORD (${missing.length}, not required in this run):`,
        ...missing.map((title) => `    - ${title}`),
      ]
    : [];
  return [
    pass,
    ...skipped.map((title) => `skipped [signed-in] ${title}`),
    "",
    ...(line ? [line, ""] : []),
    end,
    "",
    ...block,
  ]
    .map(
      (line) =>
        `Staging journeys\tRun the journeys\t2026-12-21T22:18:14.6220893Z ${line}`
    )
    .join("\n");
}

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
    if (RE_LIST_PATH.test(text)) return contentsOf([]);
    if (text.includes("/contents/"))
      throw new Error("gh: Not Found (HTTP 404)");
    if (text.includes("/actions/runs?")) return '{"workflow_runs":[]}';
    if (text.includes("/check-runs"))
      return '{"check_runs":[{"name":"a","status":"completed","conclusion":"success"}]}';
    if (text.startsWith("run list"))
      return `[{"databaseId":1,"displayTitle":"Staging Smoke ${SHA}","event":"workflow_run","status":"completed","conclusion":"success","url":"u"}]`;
    if (text.includes("/jobs")) return JSON.stringify({ jobs: GOOD_JOBS });
    if (text.startsWith("run view")) return journeysLog([]);
    if (text.startsWith("issue list")) return "[]";
    throw new Error(`unexpected ${text}`);
  };
  const { checks } = run({ version: "v1.0.1", sha: SHA, gh });
  assert.deepEqual(
    checks.map((check) => check.ok),
    // The last one: this fake answers no commit history, so the sites are unread.
    [true, false, true, true, true, true, true, false]
  );
  assert.throws(() => run({ version: "1.0", sha: SHA, gh }), RE_VERSION);
  assert.throws(() => run({ version: "v1.0.1", sha: "abc", gh }), RE_SHA);
});

test("a re-run that went green replaces the failed attempt of the same name", () => {
  const runs = [
    { id: 1, name: "a", status: "completed", conclusion: "failure" },
    { id: 2, name: "a", status: "completed", conclusion: "success" },
  ];
  assert.equal(latestPerCheck(runs).length, 1);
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

const deploy = (id, suite, conclusion) => ({
  id,
  name: "Deploy staging",
  status: "completed",
  conclusion,
  check_suite: { id: suite },
});

test("a failed deploy is not hidden by a later one of another workflow", () => {
  const checkRuns = [deploy(1, 10, "failure"), deploy(2, 20, "success")];
  const report = (workflowRuns, runs = checkRuns) =>
    run({
      version: "v1.0.1",
      sha: SHA,
      gh: fakeGh({
        checkRunPages: () => runs,
        contents: () => "{}",
        workflowRuns,
      }),
    }).checks[2];
  const two = [
    { check_suite_id: 10, path: ".github/workflows/deploy-gms-workers.yml" },
    {
      check_suite_id: 20,
      path: ".github/workflows/deploy-gmsdash-workers.yml",
    },
  ];
  const failed = report(two);
  assert.equal(failed.ok, false);
  assert.match(failed.detail, RE_ONE_DEPLOY);
  // The same workflow started again: only its newest attempt counts.
  const again = two.map((item) => ({ ...item, path: two[0].path }));
  assert.equal(report(again).ok, true);
  assert.equal(report(again, [...checkRuns].reverse()).ok, true);
  // GitHub did not name the workflow: nothing may be hidden.
  assert.equal(report([]).ok, false);
});

function fakeGh({ checkRunPages, contents, workflowRuns = [] }) {
  return (args) => {
    const text = args.join(" ");
    if (text.startsWith("release list")) return '[{"tagName":"v1.0.0"}]';
    if (text.includes("/compare/")) return '{"ahead_by":2}';
    if (text.includes("/contents/")) return contents();
    if (text.includes("/actions/runs?"))
      return JSON.stringify({ workflow_runs: workflowRuns });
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
  // Read twice: for CI, and for the public sites.
  assert.deepEqual(seen, [1, 2, 1, 2]);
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

test("the journeys log yields every skip and marks the missing-account ones", () => {
  const parsed = parseJourneysLog(
    journeysLog([ADMIN, CAP], { missing: [ADMIN] })
  );
  assert.equal(parsed.complete, true);
  assert.deepEqual(parsed.skips, [
    { journey: ADMIN, missingAccount: true },
    { journey: CAP, missingAccount: false },
  ]);
  // The label skip-report.ts adds is not part of the journey's name.
  for (const label of [
    "[accepted skip: #4343, review by 2027-01-31]",
    "[NOT an accepted skip: release readiness will say NOT READY]",
  ])
    assert.deepEqual(
      parseJourneysLog(journeysLog([ADMIN], { missing: [`${ADMIN} ${label}`] }))
        .skips,
      [{ journey: ADMIN, missingAccount: true }]
    );
  // The plain log of the jobs API (no job and step columns) reads the same.
  const plain = parseJourneysLog(
    [
      `2026-12-21T22:18:14.1Z skipped [signed-in] ${CAP}`,
      "2026-12-21T22:18:15.0Z journey counts: passed 0, skipped 1, total 1",
      "2026-12-21T22:18:15.1Z run passed",
    ].join("\n")
  );
  assert.deepEqual(plain.skips, [{ journey: CAP, missingAccount: false }]);
});

test("a required journey that skipped for a missing account fails and is named", () => {
  const check = checkJourneySkips(
    journeysLog([ADMIN], { missing: [ADMIN] }),
    [],
    TODAY
  );
  assert.equal(check.ok, false);
  assert.ok(check.detail.includes(ADMIN));
  assert.ok(check.detail.includes("missing account"));
  assert.ok(check.detail.includes("NOT ACCEPTED"));
});

test("an accepted skip passes and is still named with its issue and date", () => {
  const check = checkJourneySkips(
    journeysLog([ADMIN], { missing: [ADMIN] }),
    [entry(ADMIN)],
    TODAY
  );
  assert.equal(check.ok, true);
  assert.ok(check.detail.includes(ADMIN));
  assert.ok(check.detail.includes("#4343, review by 2027-01-31"));
  // One entry accepts one journey only.
  assert.equal(
    checkJourneySkips(journeysLog([ADMIN, CAP]), [entry(ADMIN)], TODAY).ok,
    false
  );
});

test("an accepted skip is suggested for review only when the log names a pass", () => {
  const pass = `ok [signed-in] ${ADMIN} (retry #1)`;
  const log = journeysLog([], { pass });
  const check = checkJourneySkips(log, [entry(ADMIN), entry(CAP)], TODAY);
  assert.equal(check.ok, true);
  assert.ok(check.detail.includes(`${ADMIN} (accepted but did not skip`));
  assert.ok(!check.detail.includes(CAP));

  const skipped = checkJourneySkips(
    journeysLog([ADMIN], { pass }),
    [entry(ADMIN)],
    TODAY
  );
  assert.equal(skipped.ok, true);
  assert.ok(!skipped.detail.includes("accepted but did not skip"));

  const blocked = checkJourneySkips(
    journeysLog([CAP], { pass }),
    [entry(ADMIN)],
    TODAY
  );
  assert.equal(blocked.ok, false);
  assert.ok(blocked.detail.includes(`${ADMIN} (accepted but did not skip`));
  assert.ok(blocked.detail.includes("NOT ACCEPTED"));
});

test("an accepted skip past its review date no longer passes", () => {
  const log = journeysLog([ADMIN]);
  assert.equal(checkJourneySkips(log, [entry(ADMIN)], "2027-01-31").ok, true);
  const late = checkJourneySkips(log, [entry(ADMIN)], "2027-02-01");
  assert.equal(late.ok, false);
  assert.ok(late.detail.includes("review date 2027-01-31 passed"));
});

test("the journey check fails closed", () => {
  for (const log of [
    "",
    journeysLog([], { end: "run failed" }),
    // The report names more skips than it lists: the format changed.
    `${journeysLog([])}\nJourneys skipped for a missing secret: 2`,
  ])
    assert.equal(checkJourneySkips(log, [], TODAY).ok, false);
  for (const bad of [
    null,
    {},
    [entry(ADMIN, { issue: undefined })],
    [entry(ADMIN, { reviewBy: "soon" })],
  ])
    assert.equal(checkJourneySkips(journeysLog([]), bad, TODAY).ok, false);
  assert.equal(checkJourneySkips(journeysLog([]), [], TODAY).ok, true);
});

test("an unreadable journeys log is NOT READY, not a crash", () => {
  const base = fakeGh({ checkRunPages: () => [], contents: () => "{}" });
  const gh = (args) => {
    const text = args.join(" ");
    if (text.startsWith("run list"))
      return `[{"databaseId":1,"displayTitle":"Staging Smoke ${SHA}","event":"workflow_run","status":"completed","conclusion":"success","url":"u"}]`;
    if (text.includes("/jobs")) return JSON.stringify({ jobs: GOOD_JOBS });
    if (text.startsWith("run view")) throw new Error("HTTP 410 log expired");
    return base(args);
  };
  const { checks, report } = run({ version: "v1.0.1", sha: SHA, gh });
  assert.equal(checks[4].ok, false);
  assert.ok(checks[4].detail.includes("could not read"));
  assert.match(report, RE_NOT_READY);
});

test("an unreadable staging job list leaves a NOT READY report", () => {
  const base = fakeGh({ checkRunPages: () => [], contents: () => "{}" });
  let logReads = 0;
  const gh = (args) => {
    const text = args.join(" ");
    if (text.startsWith("run list"))
      return `[{"databaseId":1,"displayTitle":"Staging Smoke ${SHA}","event":"workflow_run","status":"completed","conclusion":"success","url":"u"}]`;
    if (text.includes("/jobs")) throw new Error("HTTP 503");
    if (text.startsWith("run view")) {
      logReads += 1;
      return journeysLog([]);
    }
    return base(args);
  };
  const { checks, report } = run({ version: "v1.0.1", sha: SHA, gh });
  assert.equal(checks[3].ok, false);
  assert.match(checks[3].detail, RE_COULD_NOT);
  assert.equal(checks[4].ok, false);
  assert.match(checks[4].detail, RE_COULD_NOT);
  assert.equal(logReads, 0);
  assert.match(report, RE_NOT_READY);
});

for (const [description, runState, jobState] of [
  ["the run failed", { conclusion: "failure" }, {}],
  ["the run is in progress", { status: "in_progress", conclusion: null }, {}],
  ["the journey job failed", {}, { conclusion: "failure" }],
  ["the journey job was skipped", {}, { conclusion: "skipped" }],
  [
    "the journey job is in progress",
    {},
    { status: "in_progress", conclusion: null },
  ],
]) {
  test(`a passing log does not count when ${description}`, () => {
    const base = fakeGh({ checkRunPages: () => [], contents: () => "{}" });
    const older = {
      databaseId: 1,
      displayTitle: `Staging Smoke ${SHA}`,
      event: "workflow_run",
      status: "completed",
      conclusion: "success",
      url: "older",
    };
    const newest = { ...older, databaseId: 2, url: "newest", ...runState };
    const jobRequests = [];
    let logReads = 0;
    let acceptedListReads = 0;
    const gh = (args) => {
      const text = args.join(" ");
      if (text.startsWith("run list")) return JSON.stringify([newest, older]);
      if (text.includes("/jobs")) {
        jobRequests.push(text);
        const jobs = GOOD_JOBS.map((job) =>
          job.name === "Staging journeys" ? { ...job, ...jobState } : job
        );
        return JSON.stringify({ jobs });
      }
      if (text.startsWith("run view")) {
        logReads += 1;
        return journeysLog([]);
      }
      if (RE_LIST_PATH.test(text)) {
        acceptedListReads += 1;
        return contentsOf([]);
      }
      return base(args);
    };
    const { checks } = run({ version: "v1.0.1", sha: SHA, gh });
    assert.equal(checks[4].ok, false);
    assert.equal(logReads, 0);
    assert.equal(acceptedListReads, 0);
    assert.ok(jobRequests.every((request) => request.includes("/runs/2/jobs")));
  });
}

test("the written list holds only today's known skips, each with an issue and date", () => {
  const list = JSON.parse(
    readFileSync(
      new URL("./accepted-journey-skips.json", import.meta.url),
      "utf8"
    )
  );
  assert.deepEqual(list.map((item) => item.journey.split(" > ")[1]).sort(), [
    "admin-audit.signed-in.spec.ts",
    "admin-people.signed-in.spec.ts",
    "admin-sign-in.signed-in.spec.ts",
    "printix-rehearsal.spec.ts",
  ]);
  const titles = list.map((item) => item.journey);
  assert.equal(checkJourneySkips(journeysLog(titles), list, TODAY).ok, true);
});

const STAMP = "2026-12-21T22:18:14.6220893Z ";

test("a skip the parser does not recognise is never ignored", () => {
  const counts = "journey counts: passed 1, skipped 1, total 2";
  for (const line of [
    `loading...skipped [signed-in] ${CAP}`,
    `skipped [signed-in] ${CAP}\u2028more`,
    `skipped [signed-in] ${CAP}\u2029more`,
    `skipped [signed-in] ${CAP}\rmore`,
    `\u001b[2Kskipped [signed-in] ${CAP}`,
    `skipped [signed in] ${CAP}`,
  ]) {
    const log = [line, counts, "run passed"].join(`\n${STAMP}`);
    assert.equal(checkJourneySkips(log, [], TODAY).ok, false, line);
  }
});

test("the counts line must be there once and add up", () => {
  for (const counts of [
    "",
    "journey counts: passed 1, skipped 1, total 2",
    "journey counts: passed 1, skipped 0, total 3",
    "journey counts: passed 1, skipped 0, total 1\njourney counts: passed 1, skipped 0, total 1",
  ])
    assert.equal(
      checkJourneySkips(journeysLog([], { counts }), [], TODAY).ok,
      false,
      counts
    );
});

/** Drives the real staging reporter and returns what it printed. */
function reported(results, metadata = {}, setupOutput = "") {
  const printed = [];
  const reporter = new SafeListReporter();
  reporter.out = { write: (text) => printed.push(text) };
  const tests = results.map(([title, status], index) => ({
    id: String(index),
    expectedStatus: "passed",
    location: { file: "a.spec.ts" },
    parent: { project: () => ({ name: "signed-in" }) },
    titlePath: () => ["", "signed-in", title],
    status,
  }));
  reporter.onBegin({ metadata }, { allTests: () => tests });
  if (setupOutput) reporter.onStdOut(setupOutput);
  for (const item of tests)
    if (item.status)
      reporter.onTestEnd(item, {
        errors: [],
        retry: 0,
        status: item.status,
      });
  reporter.onEnd({ status: "passed" });
  return printed.join("");
}

test("a result after partial setup output starts on its own line", () => {
  const output = reported(
    [["needs an account", "skipped"]],
    {},
    "Setup progress"
  );
  const checked = parseJourneysLog(output);
  assert.equal(checked.complete, true);
  assert.deepEqual(checked.skips, [
    { journey: "signed-in > needs an account", missingAccount: false },
  ]);
});

test("the reporter prints counts that readiness reads back", () => {
  const output = reported([
    ["a", "passed"],
    ["b", "skipped"],
  ]);
  assert.ok(
    output.includes("\njourney counts: passed 1, skipped 1, total 2\n")
  );
  assert.ok(output.endsWith("\nrun passed\n"));
  assert.deepEqual(parseJourneysLog(output), {
    complete: true,
    passes: ["signed-in > a"],
    skips: [{ journey: "signed-in > b", missingAccount: false }],
  });
  // A test that never reported leaves the numbers short.
  assert.equal(
    parseJourneysLog(reported([["a", "passed"], ["b"]])).complete,
    false
  );
});

/** A repository holding only `files`, for the quarantine scan. */
function sourcesFound(files) {
  const root = mkdtempSync(join(tmpdir(), "quarantine-"));
  try {
    for (const [name, source] of Object.entries(files)) {
      mkdirSync(join(root, name, ".."), { recursive: true });
      writeFileSync(join(root, name), source);
    }
    return quarantinedSources(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("a quarantine tag in any journey source is found, not only in specs", () => {
  const tag = "@quarantine-issue-12-until-2026-12-30";
  assert.deepEqual(
    sourcesFound({
      "tests/staging/helpers.ts": `export const TAG = "${tag}";`,
      "tests/staging/a.spec.ts": 'test("x", { tag: TAG }, f);',
      "tests/kit/shared.ts": `export const describeTag = "${tag}";`,
      "tests/staging/playwright.config.ts": `const Q = /${QUARANTINE_GREP_SOURCE}/u;`,
    }),
    ["tests/kit/shared.ts", "tests/staging/helpers.ts"]
  );
});

test("a quarantine cannot be accepted, so no later journey hides behind it", () => {
  const output = reported([["a", "passed"]], {
    quarantinedJourneys: ["tests/staging/helpers.ts"],
  });
  const line = "quarantine > tests/staging/helpers.ts";
  const check = checkJourneySkips(output, [entry(line)], TODAY);
  assert.equal(check.ok, false);
  assert.ok(check.detail.includes(line));
  assert.ok(check.detail.includes("cannot be accepted"));
});

test("the scan does not report its own source or the config", () => {
  const real = (name) =>
    readFileSync(new URL(`../../${name}`, import.meta.url), "utf8");
  const names = [
    "tests/staging/journey-policy.ts",
    "tests/staging/playwright.config.ts",
  ];
  assert.deepEqual(
    sourcesFound(Object.fromEntries(names.map((name) => [name, real(name)]))),
    []
  );
});

test("a date that cannot be read accepts nothing", () => {
  const log = journeysLog([ADMIN]);
  for (const today of ["", "soon", "2027-02-31", undefined])
    assert.equal(
      checkJourneySkips(log, [entry(ADMIN)], today).ok,
      false,
      String(today)
    );
});

test("raw error text stays on one short line of the report", () => {
  const noisy = () => {
    throw new Error(`boom\nPASS  Staging Smoke\r\u2028${"x".repeat(5000)}`);
  };
  const { check } = judged(CAP, noisy);
  assert.equal(check.ok, false);
  assert.ok(check.detail.includes("accepted-journey-skips.json"));
  assert.ok(!RE_LINE_BREAK.test(check.detail));
  assert.ok(check.detail.length <= 340, String(check.detail.length));
});

test("a very long block line is read quickly", () => {
  const long = `    - x${" [accepted skip".repeat(4000)}`;
  const started = performance.now();
  parseJourneysLog(
    ["Journeys skipped for a missing secret: 1", long].join("\n")
  );
  assert.ok(performance.now() - started < 500);
});

/** run() on a commit whose log skips `journey` and whose list is `listAt`. */
function judged(journey, listAt, log = journeysLog([journey])) {
  const base = fakeGh({ checkRunPages: () => [], contents: () => "{}" });
  const asked = [];
  const gh = (args) => {
    const text = args.join(" ");
    if (RE_LIST_PATH.test(text)) {
      asked.push(text);
      return listAt();
    }
    if (text.startsWith("run list"))
      return `[{"databaseId":1,"displayTitle":"Staging Smoke ${SHA}","event":"workflow_run","status":"completed","conclusion":"success","url":"u"}]`;
    if (text.includes("/jobs")) return JSON.stringify({ jobs: GOOD_JOBS });
    if (text.startsWith("run view")) return log;
    return base(args);
  };
  const { checks } = run({ version: "v1.0.1", sha: SHA, gh, today: TODAY });
  return { check: checks[4], asked };
}

test("the release reads only the named journey step in a prefixed job log", () => {
  const actual = journeysLog([CAP]);
  const setup = journeysLog([]).replaceAll(
    "\tRun the journeys\t",
    "\tSet up\t"
  );
  const list = () => contentsOf([entry(CAP)]);
  const combined = judged(CAP, list, [setup, actual].join("\n")).check;
  assert.equal(combined.ok, true, combined.detail);

  const unknown = actual.replaceAll("\tRun the journeys\t", "\tUNKNOWN STEP\t");
  const unattributed = judged(CAP, list, unknown).check;
  assert.equal(unattributed.ok, true, unattributed.detail);
  const missingStep = judged(CAP, list, [setup, unknown].join("\n")).check;
  assert.equal(missingStep.ok, false, missingStep.detail);
});

test("the accepted list is the one on the judged commit", () => {
  // Accepted on that commit, unknown to the list beside this script.
  const added = judged(CAP, () => contentsOf([entry(CAP)]));
  assert.equal(added.check.ok, true, added.check.detail);
  assert.ok(added.asked[0].endsWith(`accepted-journey-skips.json?ref=${SHA}`));
  // Listed beside this script, not on that commit.
  const written = JSON.parse(
    readFileSync(
      new URL("./accepted-journey-skips.json", import.meta.url),
      "utf8"
    )
  )[0].journey;
  assert.equal(judged(written, () => contentsOf([])).check.ok, false);
  const unreadable = judged(written, () => {
    throw new Error("gh: Not Found (HTTP 404)");
  });
  assert.equal(unreadable.check.ok, false);
  assert.ok(unreadable.check.detail.includes("accepted-journey-skips.json"));
});

test("a review date is a real date no more than 120 days ahead", () => {
  const log = journeysLog([ADMIN]);
  const judge = (reviewBy) =>
    checkJourneySkips(log, [entry(ADMIN, { reviewBy })], TODAY).ok;
  for (const bad of ["9999-99-99", "2027-02-31", "2027-13-01", "2027-04-22"])
    assert.equal(judge(bad), false, bad);
  assert.equal(judge("2027-04-21"), true);
});

test("the review day ends at midnight in Grenada", () => {
  assert.equal(grenadaDate(new Date("2027-02-01T03:59:00Z")), "2027-01-31");
  assert.equal(grenadaDate(new Date("2027-02-01T04:00:00Z")), "2027-02-01");
});

const PARKED_TITLE = "desktop > games-bingo.spec.ts > a game";
const PARKED_TODAY = "2027-01-01";
const GAMES_ONLY = () => [
  {
    spec: "games-bingo.spec.ts",
    reason: "Parked product",
    issue: 4336,
    reviewBy: "2027-01-31",
  },
];
const warnedLog = (counts) =>
  [
    `warning, parked product: ${PARKED_TITLE}`,
    `journey counts: ${counts}`,
    "run passed",
  ].join("\n");
const WARNED = warnedLog("passed 1, skipped 0, warned 1, total 2");

test("a parked warning is named, and refused when the journey is not listed", () => {
  const listed = checkParked(WARNED, GAMES_ONLY, PARKED_TODAY);
  assert.deepEqual([listed.ok, listed.warn], [true, true]);
  assert.ok(
    listed.detail.includes(`${PARKED_TITLE} (warning, parked product)`)
  );
  const unlisted = checkParked(
    WARNED,
    () => [{ ...GAMES_ONLY()[0], spec: "salesbus-today.spec.ts" }],
    PARKED_TODAY
  );
  assert.equal(unlisted.ok, false);
  assert.ok(unlisted.detail.includes("NOT PARKED"));
});

test("a list that cannot be read at the judged commit parks nothing", () => {
  const unreadable = () => {
    throw new Error("gh: Not Found (HTTP 404)");
  };
  assert.equal(checkParked(WARNED, unreadable, PARKED_TODAY).ok, false);
});

test("an old log, no report and a short report never invent a pass", () => {
  const old = checkParked(journeysLog([]), GAMES_ONLY, PARKED_TODAY);
  assert.deepEqual([old.ok, old.warn], [true, false]);
  assert.equal(old.detail, "no parked journey failed");
  const none = checkParked("", GAMES_ONLY, PARKED_TODAY);
  assert.ok(none.detail.startsWith("not read"));
  assert.equal(checkJourneySkips("", [], "2026-12-22").ok, false);
  const short = warnedLog("passed 0, skipped 0, warned 1, total 5");
  assert.equal(checkParked(short, () => [], PARKED_TODAY).ok, false);
  assert.equal(checkJourneySkips(short, [], "2026-12-22").ok, false);
});

test("parked review dates warn even when all journeys pass", () => {
  for (const [reviewBy, message] of [
    ["2026-12-31", "passed"],
    ["2027-01-01", ""],
    ["2027-05-01", ""],
    ["2027-05-02", "more than 120 days ahead"],
    ["2027-02-31", "no real review date"],
  ]) {
    const parked = () => [{ ...GAMES_ONLY()[0], reviewBy }];
    const check = checkParked(journeysLog([]), parked, PARKED_TODAY);
    assert.deepEqual([check.ok, check.warn], [true, Boolean(message)]);
    if (message) {
      assert.ok(check.detail.includes(message));
      assert.ok(check.detail.includes("games-bingo.spec.ts"));
      assert.ok(check.detail.includes("#4336"));
    }
  }
});

test("release readiness reports a parked review date without a staging run log", () => {
  const { report } = run({
    version: "v1.0.1",
    sha: SHA,
    today: "2027-02-01",
    gh: fakeGh({
      checkRunPages: () => [],
      contents: () => contentsOf(GAMES_ONLY()),
    }),
  });
  assert.match(report, RE_NOT_READY);
  assert.ok(report.includes("WARN  Parked-product journeys"));
  assert.ok(
    report.includes(
      "games-bingo.spec.ts (review date 2027-01-31 passed, #4336)"
    )
  );
});

test("the list of the judged commit is read and validated", () => {
  const asked = [];
  const served = (list) => (path) => {
    asked.push(path);
    return { content: Buffer.from(JSON.stringify(list)).toString("base64") };
  };
  const entry = { spec: "games-bingo.spec.ts", reason: "parked" };
  assert.deepEqual(parkedAt(served([entry]), "o/r", SHA), [entry]);
  assert.equal(
    asked[0],
    `repos/o/r/contents/scripts/ops/parked-journeys.json?ref=${SHA}`
  );
  const bad = [entry, { spec: "gms-desk.spec.ts", reason: "parked" }];
  assert.equal(parkedAt(served(bad), "o/r", SHA).length, 0);
});
