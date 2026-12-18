import assert from "node:assert/strict";
import test from "node:test";
import {
  describePlan,
  formatDuration,
  GITHUB_ONLY,
  judgePort,
  judgeResources,
  memoryLimits,
  parseArgs,
  planStages,
  portsFor,
  renderReport,
  STAGE_IDS,
} from "./ci-local.mjs";

const ids = (options) =>
  planStages(parseArgs(options)).map((stage) => stage.id);

test("stages run in CI order and the optional fuzz stage is off by default", () => {
  assert.deepEqual(STAGE_IDS, [
    "preflight",
    "static",
    "rules",
    "web",
    "api",
    "fuzz",
    "browser",
    "coverage",
  ]);
  assert.deepEqual(ids([]), [
    "preflight",
    "static",
    "rules",
    "web",
    "api",
    "browser",
    "coverage",
  ]);
});

test("--with-fuzz adds the fuzz stage between api and browser", () => {
  assert.deepEqual(ids(["--with-fuzz"]).slice(3, 6), ["web", "api", "fuzz"]);
});

test("--only keeps CI order whatever order it was given, and can name fuzz", () => {
  assert.deepEqual(ids(["--only", "rules,static"]), ["static", "rules"]);
  assert.deepEqual(ids(["--only", "fuzz"]), ["fuzz"]);
  assert.deepEqual(ids(["--only=static", "--only", "web"]), ["static", "web"]);
});

test("--from starts at that stage", () => {
  assert.deepEqual(ids(["--from", "api"]), ["api", "browser", "coverage"]);
  assert.deepEqual(ids(["--from", "api", "--with-fuzz"]), [
    "api",
    "fuzz",
    "browser",
    "coverage",
  ]);
});

test("flags parse and unknown input is refused", () => {
  const options = parseArgs(["--keep-going", "--list", "--with-fuzz"]);
  assert.equal(options.keepGoing, true);
  assert.equal(options.list, true);
  assert.equal(options.withFuzz, true);
  assert.throws(
    () => parseArgs(["--nope"]),
    (error) => error.message.includes("Unknown argument")
  );
  assert.throws(
    () => parseArgs(["--only", "lint"]),
    (error) => error.message.includes('Unknown stage "lint"')
  );
  assert.throws(
    () => parseArgs(["--from", "lint"]),
    (error) => error.message.includes('Unknown stage "lint"')
  );
  assert.throws(
    () => parseArgs(["--only"]),
    (error) => error.message.includes("needs a value")
  );
  assert.throws(
    () => parseArgs(["--only", "--list"]),
    (error) => error.message.includes("needs a value")
  );
  assert.throws(
    () => parseArgs(["--only", "static", "--from", "api"]),
    (error) => error.message.includes("not both")
  );
});

test("--list names every stage, its commands and the GitHub-only checks", () => {
  const text = describePlan(parseArgs(["--only", "static"]));
  for (const id of STAGE_IDS) assert.ok(text.includes(`  ${id}  `));
  assert.ok(text.includes("static  [run]"));
  assert.ok(text.includes("rules  [skip]"));
  assert.ok(text.includes("fuzz  [skip (optional"));
  assert.ok(text.includes("pnpm check:ci"));
  assert.ok(text.includes("ruff check src scripts tests"));
  for (const [name] of GITHUB_ONLY) assert.ok(text.includes(name));
});

test("every stage has steps that name a command", () => {
  const text = describePlan(parseArgs([]));
  assert.ok(text.includes("scripts/verification/run.mjs backend"));
  assert.ok(text.includes("scripts/verification/ci-local-browser.sh"));
  assert.ok(text.includes("scripts/guardrails/check-coverage.mjs --only api"));
});

test("a port we bind must be free, a service we use must be up", () => {
  const entry = { port: 8000, what: "FastAPI" };
  assert.equal(judgePort(entry, "free", true).status, "fail");
  assert.equal(judgePort(entry, "free", false).status, "pass");
  assert.equal(judgePort(entry, "up", false).status, "fail");
  assert.equal(judgePort(entry, "up", true).status, "pass");
});

test("home-stack ports are reported, never failed", () => {
  const surface = { port: 8081, what: "SURFACE web (nginx)" };
  assert.equal(judgePort(surface, "info", true).status, "pass");
  assert.ok(judgePort(surface, "info", true).detail.includes("never bound"));
  assert.equal(judgePort(surface, "info", false).status, "pass");
});

test("the browser stage needs the app ports from docs/ports.md", () => {
  const markdown = [
    "## Web apps",
    "",
    "| App | Package | Port |",
    "| --- | --- | --- |",
    "| auth | `@barrelsgd/web-auth` | 3000 |",
    "| gms | `@barrelsgd/web-gms` | 3003 |",
    "",
  ].join("\n");
  const browser = portsFor(["browser"], markdown);
  assert.ok(browser.some((p) => p.port === 3000 && p.want === "free"));
  assert.ok(browser.some((p) => p.port === 3003 && p.want === "free"));
  // The dev stack is information only: the stage runs its own on free ports.
  for (const port of [8000, 5432, 6379, 1025, 8025])
    assert.ok(browser.some((p) => p.port === port && p.want === "info"));
  assert.ok(browser.every((p) => p.want !== "up"));
  const home = portsFor(["static"], markdown);
  assert.deepEqual(
    home.map((p) => p.port),
    [8000, 5432, 6379, 1025, 8025, 8081, 8082, 8083, 9000, 3100]
  );
  assert.ok(home.every((p) => p.want === "info"));
});

test("disk and memory thresholds", () => {
  const GIB = 1024 ** 3;
  const ok = judgeResources({ diskBytes: 100 * GIB, memMiB: 16_000 });
  assert.deepEqual(
    ok.map((c) => c.status),
    ["pass", "pass"]
  );
  const tight = judgeResources({ diskBytes: 10 * GIB, memMiB: 3000 });
  assert.deepEqual(
    tight.map((c) => c.status),
    ["warn", "warn"]
  );
  const bad = judgeResources({ diskBytes: 1 * GIB, memMiB: 500 });
  assert.deepEqual(
    bad.map((c) => c.status),
    ["fail", "fail"]
  );
});

test("durations", () => {
  assert.equal(formatDuration(42_000), "42s");
  assert.equal(formatDuration(65_000), "1m 05s");
});

test("the report is static, escapes text and lists every section", () => {
  const html = renderReport({
    meta: {
      sha: "abc",
      shortSha: "abc",
      branch: "feat/<x>",
      dirty: true,
      started: "2026-12-17T00:00:00.000Z",
      totalMs: 61_000,
      options: "--only static",
    },
    results: [
      {
        id: "static",
        title: "Static checks",
        status: "fail",
        ms: 5000,
        log: "static.log",
        steps: [{ name: "a & b", status: "fail", detail: "exit 1" }],
      },
    ],
    notRun: [{ id: "web", reason: "skipped after an earlier failure" }],
    artifacts: [{ label: "Coverage: api", href: "../x/index.html" }],
  });
  assert.ok(html.includes("FAILED"));
  assert.ok(html.includes('<a href="static.log">log</a>'));
  assert.ok(html.includes("feat/&lt;x&gt;"));
  assert.ok(html.includes("a &amp; b"));
  assert.ok(html.includes("Coverage: api"));
  assert.ok(html.includes("web: skipped after an earlier failure"));
  for (const [name] of GITHUB_ONLY) assert.ok(html.includes(name));
  for (const bad of ["<script", 'src="http', 'href="http'])
    assert.ok(!html.includes(bad));
});

test("memory limits are added but never override the caller's", () => {
  assert.deepEqual(memoryLimits({}), {
    NODE_OPTIONS: "--max-old-space-size=3072",
    TEST_WORKERS: "3",
    HEAVY_MAX_SECONDS: "10800",
  });
  assert.deepEqual(
    memoryLimits({
      NODE_OPTIONS: "--max-old-space-size=8192",
      HEAVY_MAX_SECONDS: "60",
      TEST_WORKERS: "2",
    }),
    {}
  );
  assert.equal(
    memoryLimits({ NODE_OPTIONS: "--trace-warnings" }).NODE_OPTIONS,
    "--trace-warnings --max-old-space-size=3072"
  );
});
