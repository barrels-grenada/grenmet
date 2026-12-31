import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  CI_RUN_ENVIRONMENT,
  describePlan,
  formatDuration,
  judgePort,
  judgeResources,
  memoryLimits,
  NOT_COVERED_HEADING,
  NOT_COVERED_LOCALLY,
  nestedHeavyProblem,
  notCoveredLines,
  parseArgs,
  planStages,
  portsFor,
  renderReport,
  resolveArgs,
  STAGE_IDS,
  STAGES,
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
  for (const [name] of NOT_COVERED_LOCALLY) assert.ok(text.includes(name));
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
  for (const [name] of NOT_COVERED_LOCALLY) assert.ok(html.includes(name));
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

// --- what a local pass does not cover ---------------------------------------

test("the not-covered table is pinned: a change to it must change this test", () => {
  assert.deepEqual(
    NOT_COVERED_LOCALLY.map(([name]) => name),
    [
      "CodeQL",
      "dependency-review",
      "secret-scan",
      "ai-review",
      "rulesets drift",
      "smokeshow",
      "staging-smoke",
      "live-contract",
      "deploys",
      "API endpoint ledger",
      "alembic upgrade head smoke and CMS migration rollback test",
      "Trivy filesystem scan",
      "Docker image builds and image smoke",
      "core storage integration",
      "openapi.json freshness",
      "pull-request UI smoke",
      "SURFACE build and tests",
    ]
  );
  for (const [name, why] of NOT_COVERED_LOCALLY) {
    assert.ok(name && why, `${name} needs a reason`);
  }
});

test("the list prints under one heading and says GitHub CI stays the gate", () => {
  assert.equal(NOT_COVERED_HEADING, "Not covered locally (GitHub CI only)");
  const lines = notCoveredLines();
  assert.equal(lines[0], NOT_COVERED_HEADING);
  assert.ok(lines[1].includes("stays the required gate"));
  assert.equal(lines.length, NOT_COVERED_LOCALLY.length + 2);
  const html = renderReport({
    meta: {
      sha: "abc",
      shortSha: "abc",
      branch: "main",
      dirty: false,
      started: "2026-12-18T00:00:00.000Z",
      totalMs: 1000,
      options: "(none)",
    },
    results: [],
    notRun: [],
    artifacts: [],
  });
  assert.ok(html.includes(`<h2>${NOT_COVERED_HEADING}</h2>`));
  assert.ok(html.includes("stays the required gate"));
});

test("the gates the review named run in a stage, none of them is listed as not covered", () => {
  const commands = STAGES.flatMap((stage) =>
    stage.steps.map((step) => [step.command, ...step.args].join(" "))
  ).join("\n");
  for (const needle of [
    "guardrails --base {mergeBase} --head HEAD",
    "check-commit-trailers.mjs --base {mergeBase} --head HEAD",
    "check-docker-workspaces.mjs",
    "unittest discover",
    "design-system:check",
    "design-system:contrast",
    "--strict-peer-dependencies",
    "--compare-tiers",
    "@barrelsgd/api-client run type-check",
    "@barrelsgd/api-client run build",
    "scripts/verification/collectors.sh",
  ])
    assert.ok(commands.includes(needle), `no step runs ${needle}`);
  const monitoring = STAGES.flatMap((stage) => stage.steps).find((step) =>
    step.name.startsWith("monitoring script tests")
  );
  assert.equal(monitoring.cwd, "scripts/monitoring");
});

test("{mergeBase} and {base} resolve once, from the --base ref", () => {
  const seen = [];
  const lookup = (ref) => {
    seen.push(ref);
    return "abc123";
  };
  assert.deepEqual(
    resolveArgs(
      ["--base", "{mergeBase}", "--head", "HEAD", "{base}"],
      "origin/dev",
      lookup
    ),
    ["--base", "abc123", "--head", "HEAD", "origin/dev"]
  );
  assert.deepEqual(
    resolveArgs(["{mergeBase}", "{mergeBase}"], "origin/dev", lookup),
    ["abc123", "abc123"]
  );
  assert.deepEqual(seen, ["origin/dev", "origin/dev"]);
  assert.deepEqual(resolveArgs(["a", "b"], "origin/dev", lookup), ["a", "b"]);
});

test("the api and fuzz stages run with CI's API environment", () => {
  for (const id of ["api", "fuzz"]) {
    const backend = STAGES.find((stage) => stage.id === id).steps[0];
    assert.equal(
      backend.env?.VERIFY_CI_ENV,
      "1",
      `${id} must match ci-api.yml`
    );
  }
});

test("every step runs in UTC like GitHub's runners", () => {
  assert.equal(CI_RUN_ENVIRONMENT.TZ, "UTC");
  assert.equal(CI_RUN_ENVIRONMENT.CI_LOCAL, "1");
});

// --- heavy's limit ----------------------------------------------------------

test("a long plan inside a default-limit heavy is refused with the invocation to use", () => {
  const message = nestedHeavyProblem({ HEAVY_INSIDE: "1" }, ["api"], true);
  assert.ok(message.includes("pnpm ci:local"));
  assert.ok(
    message.includes("HEAVY_MAX_SECONDS=10800 ~/.local/bin/heavy pnpm ci:local")
  );
});

test("nested heavy is fine for a quick plan, a long limit, the override or no heavy", () => {
  const inside = { HEAVY_INSIDE: "1" };
  assert.equal(
    nestedHeavyProblem(inside, ["preflight", "static", "rules"], true),
    undefined
  );
  assert.equal(
    nestedHeavyProblem(
      { ...inside, HEAVY_MAX_SECONDS: "10800" },
      ["api"],
      true
    ),
    undefined
  );
  assert.equal(
    nestedHeavyProblem(
      { ...inside, CI_LOCAL_ALLOW_NESTED: "1" },
      ["api"],
      true
    ),
    undefined
  );
  assert.equal(nestedHeavyProblem({}, ["api"], true), undefined);
  assert.equal(nestedHeavyProblem(inside, ["api"], false), undefined);
});

// --- browser stage images ---------------------------------------------------

const repoFile = (path) =>
  readFileSync(
    fileURLToPath(new URL(`../../${path}`, import.meta.url)),
    "utf8"
  );
const COMPOSE_REDIS = /image: (redis:7-alpine@sha256:[0-9a-f]{64})/u;
const DOCKER_PRUNE = /docker\s+(system|container|volume|image)\s+prune/u;
const UNLABELLED_REMOVE = /docker rm -f "/u;
const DIGEST = /@sha256:[0-9a-f]{64}/u;
const browserScript = repoFile("scripts/verification/ci-local-browser.sh");
const scriptImage = (variable) =>
  new RegExp(`^${variable}="([^"]+)"$`, "mu").exec(browserScript)?.[1];
const digestOf = (reference) => DIGEST.exec(reference)?.[0];

test("the browser stage starts the digests e2e.yml and the compose files pin", () => {
  const workflow = repoFile(".github/workflows/e2e.yml");
  const workflowImage = (name) =>
    new RegExp(`image: (\\S*/${name}:\\S+)`, "u").exec(workflow)?.[1];
  const postgres = scriptImage("postgres_image");
  const mailpit = scriptImage("mailpit_image");
  const redis = scriptImage("redis_image");
  for (const reference of [postgres, mailpit, redis])
    assert.ok(digestOf(reference), `${reference} must be pinned by digest`);
  assert.equal(digestOf(postgres), digestOf(workflowImage("postgres")));
  assert.equal(mailpit, workflowImage("mailpit"));
  assert.equal(
    redis,
    COMPOSE_REDIS.exec(repoFile("apps/api/fastapi/docker-compose.yml"))?.[1]
  );
  const compose = repoFile("scripts/verification/compose.yml");
  assert.ok(compose.includes(`image: ${postgres}`));
  assert.ok(compose.includes(`image: ${redis}`));
});

test("the browser stage removes only its own containers and volumes, and on any exit", () => {
  assert.ok(browserScript.includes("trap cleanup EXIT"));
  assert.ok(browserScript.includes("docker rm -f -v"));
  assert.ok(browserScript.includes("--tmpfs /data"));
  // `.Labels` is a string in `docker ps --format`; only `.Label "key"` reads one.
  assert.ok(browserScript.includes('{{.Label \\"$label_key\\"}}'));
  assert.ok(browserScript.includes('--label "$label_key=$$"'));
  assert.ok(!DOCKER_PRUNE.test(browserScript));
  assert.ok(!UNLABELLED_REMOVE.test(browserScript));
});

test("the coverage stage selects gaa-admin by its directory, not its app key", () => {
  const steps = STAGES.find((stage) => stage.id === "coverage").steps;
  const gaaAdmin = steps.find((step) => step.name === "gmsadmin coverage");
  assert.ok(gaaAdmin, "the coverage stage has a gmsadmin step");
  assert.deepEqual(gaaAdmin.args, [
    "--filter",
    "./apps/web/gaa-admin",
    "run",
    "test:coverage",
  ]);
});
