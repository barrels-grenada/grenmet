import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import worker from "../../infra/workers/promote-trigger/src/index.ts";
import {
  assertStagingOnly,
  buildBody,
  busyRuns,
  ciProblem,
  ciWaitMs,
  deps,
  devTipTier,
  effectiveRisk,
  gate,
  main,
  migrationsFromDiff,
  mismatchedMerges,
  missingSecurityReview,
  onlyPending,
  parseFirstParent,
  pullNumbers,
  safeTitle,
  unrecognisedCommits,
} from "../ops/promote-staging.mjs";
import {
  checkPromotion,
  promotionAlert,
  promotionSlot,
} from "../ops/staging-promotion-check.mjs";
import {
  accessHeaders,
  failed,
  renderSummary,
  runCheck,
  waitForHealthy,
} from "../ops/staging-smoke.mjs";
import { prRiskTier } from "./risk-tier.mjs";

const MERGE_SHA = "a".repeat(40);
const logLine = (sha, parents, subject) =>
  [sha, parents.join(" "), subject].join("\t");
const P1 = "b".repeat(40);
const P2 = "c".repeat(40);
const REAL_MERGE = logLine(
  MERGE_SHA,
  [P1, P2],
  "Merge pull request #5 from x/y"
);
const SQUASH_SHA = "d".repeat(40);
const CRAFTED_SQUASH = logLine(
  SQUASH_SHA,
  [P1],
  "Merge pull request #5 from a/b"
);
const PR_CREATE_OR_EDIT = /^pr (create|edit)/u;
const PR_MUTATION = /^pr (list|create|edit|merge)/u;

const REVIEWED_SHA = "0123456789abcdef0123456789abcdef01234567";
const REVIEWED_BODY = `Summary\n\nSecurity review: no open findings (security-reviewer, ${REVIEWED_SHA})`;
const read = (path) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const promote = read(".github/workflows/promote-staging.yml");
const monitor = read(".github/workflows/staging-promotion-check.yml");
const smoke = read(".github/workflows/staging-smoke.yml");
const JOB_LINE = /^ {2}[\w-]+:/u;
const KEY_LINE = /^ {4}([\w-]+):\s*(.*)$/u;
const PERM_BLOCK = /\npermissions:\n((?: {2}.*\n)+)/u;
const STAGING_RUN_QUERY = /--branch (staging|main --event)/u;
const CRON_LINE = /- cron:/gu;
const SERIAL_CONCURRENCY =
  /group: promote-staging\n {2}cancel-in-progress: false/u;
const EDIT_FAILED = /edit failed/u;
const STILL_ARMED = /STILL armed/u;
const ACTION_REF = /uses: ([^\s#]+)/gu;
const PINNED = /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/u;
const WORKFLOW_PERMISSIONS =
  /permissions:\n {2}contents: read\n {2}pull-requests: write\n {2}issues: write/u;
const PROMOTE_PERMISSIONS =
  /permissions:\n {2}contents: read\n {2}pull-requests: write\n\n/u;
const PIPELINE_TRIGGERS =
  /on:\n {2}push:\n {4}branches: \[staging\]\n {2}workflow_dispatch:\n$/u;
const CONTENTS_WRITE = /contents: write/u;
const FORBIDDEN_COMMANDS = /gh release|git tag|git push|--admin/u;
const PROD_PIPELINES = /pipeline-prod|deploy-prod/u;
const BODY_AREA = /\*\*area:ci\*\*/u;
const BODY_PR1 = /#1 `ci: a` \(risk:high\)/u;
const BODY_MIGRATION = /rosterrulesets20261031/u;
const BODY_SECURITY_YES =
  /#1 risk:high, security review section in its body: yes/u;
const BODY_SECURITY_NO =
  /#3 risk:high, security review section in its body: NO/u;
const BODY_AFTER_MERGE = /## After merge/u;
const SMOKE_FAILED = /FAILED/u;
const STAGING_URL = /^https:\/\/[a-z0-9-]+\.staging\.barrels\.gd\//u;
const MERGE_TARGET = /--base\s+(main|production)|--head\s+staging/u;

test("promotion, check and smoke workflows pin every action by full SHA", () => {
  for (const source of [promote, monitor, smoke])
    for (const [, ref] of source.matchAll(ACTION_REF))
      assert.match(ref, PINNED, ref);
});

test("promotion automation never targets main, production, tags or releases", () => {
  for (const source of [
    promote,
    smoke,
    read("scripts/ops/promote-staging.mjs"),
  ]) {
    assert.doesNotMatch(source, MERGE_TARGET);
    assert.doesNotMatch(source, FORBIDDEN_COMMANDS);
    assert.doesNotMatch(source, PROD_PIPELINES);
  }
  assert.throws(() => assertStagingOnly("main", "staging"));
  assert.throws(() => assertStagingOnly("staging", "main"));
  assert.doesNotThrow(() => assertStagingOnly("staging", "dev"));
});

test("promotion is off by default and the hold switch stops it", () => {
  assert.equal(gate({}).run, false);
  assert.equal(gate({ PROMOTE_STAGING_ENABLED: "false" }).run, false);
  assert.equal(gate({ PROMOTE_STAGING_ENABLED: "true" }).run, true);
  assert.equal(
    gate({ PROMOTE_STAGING_ENABLED: "true", PROMOTE_STAGING_HOLD: "true" }).run,
    false
  );
  assert.equal(
    gate({ IGNORE_ENABLED_SWITCH: "true", RESPECT_HOLD: "false" }).run,
    false
  );
  assert.equal(promote.includes("ignore_enabled_switch"), false);
  assert.equal(promote.includes("respect_hold"), false);
  const job = jobKeys(promote, "promote");
  assert.equal(job.environment, "staging-promotion");
  assert.equal(
    job.if,
    "github.ref == format('refs/heads/{0}', github.event.repository.default_branch)"
  );
  assert.ok(promote.includes("vars.PROMOTE_STAGING_ENABLED"));
  assert.ok(promote.includes("concurrency:"));
  // Weekday hourly cuts 08:17 to 17:17 Grenada time (UTC-4): 12:17 to 21:17 UTC
  // Monday to Friday. The next hourly slot is the backup for a dropped one
  // (#2537). The Cloudflare Worker starts it every three hours, day and night.
  assert.ok(promote.includes('cron: "17 12-21 * * 1-5"'));
  assert.equal(promote.match(CRON_LINE).length, 1);
  assert.ok(
    read("infra/workers/promote-trigger/wrangler.jsonc").includes(
      '"crons": ["17,48 */3 * * *"]'
    )
  );
  assert.match(promote, SERIAL_CONCURRENCY);
});

const tick = (minute) =>
  worker.scheduled(
    { scheduledTime: Date.UTC(2026, 11, 22, 15, minute) },
    { GITHUB_DISPATCH_TOKEN: "test-token" }
  );

test("each Worker minute dispatches only its own workflow on main", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", (url, init) => {
    assert.equal(init.redirect, "manual");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(init.body), { ref: "main" });
    calls.push(new URL(url).pathname);
    return new Response(null, { status: 204 });
  });
  await tick(17);
  await tick(48);
  await assert.rejects(tick(18));
  assert.deepEqual(calls, [
    "/repos/barrels-grenada/grenmet/actions/workflows/promote-staging.yml/dispatches",
    "/repos/barrels-grenada/grenmet/actions/workflows/staging-promotion-check.yml/dispatches",
  ]);
});

for (const status of [401, 403, 200, 307]) {
  test(`both dispatches expose only the status on HTTP ${status}`, async (t) => {
    t.mock.method(
      globalThis,
      "fetch",
      () => new Response("test-token", { status })
    );
    for (const minute of [17, 48]) {
      await assert.rejects(tick(minute), { message: String(status) });
    }
  });
}

const enabled = {
  PROMOTE_STAGING_ENABLED: "true",
  GH_REPO: "org/repo",
  GH_TOKEN: "test-token",
  NOW: "2026-12-22T15:48Z",
};
const slot = "2026-12-22T15:17:00.000Z";
const friday = "2026-12-18T21:17:00.000Z";

function fixCheckClock(t, now = "2026-12-22T17:00Z") {
  t.mock.method(Date, "now", () => Date.parse(now));
}

test("a manual check rejects invalid and future times", (t) => {
  fixCheckClock(t, enabled.NOW);
  assert.equal(promotionSlot(enabled.NOW), slot);
  assert.throws(() => promotionSlot("2026-12-22T11:48:00.001-04:00"), {
    message: "Check time cannot be in the future",
  });
  assert.throws(() => promotionSlot("2026-12-22"));
  assert.throws(() => promotionSlot("2026-12-22T99:48Z"));
  assert.throws(() => promotionSlot("2026-02-30T15:48Z"));
});

test("a late check uses the latest three-hour slot over 25 minutes old", (t) => {
  fixCheckClock(t, "2026-12-22T19:00Z");
  assert.equal(promotionSlot("2026-12-22T16:38Z"), slot);
  assert.equal(promotionSlot("2026-12-22T18:42Z"), slot);
  assert.equal(
    promotionSlot("2026-12-22T18:42:00.001Z"),
    "2026-12-22T18:17:00.000Z"
  );
});

test("nights and weekends have slots too", (t) => {
  fixCheckClock(t);
  assert.equal(promotionSlot("2026-12-18T17:48:00-04:00"), friday);
  assert.equal(promotionSlot("2026-12-19T00:42Z"), friday);
  assert.equal(promotionSlot("2026-12-19T00:48Z"), "2026-12-19T00:17:00.000Z");
  assert.equal(promotionSlot("2026-12-20T15:48Z"), "2026-12-20T15:17:00.000Z");
  assert.equal(promotionSlot("2026-12-22T00:20Z"), "2026-12-21T21:17:00.000Z");
});

const label = "staging-promotion-missed";
const LOCAL_SLOT = /11:17\sAM in Grenada/u;
const run = {
  id: 42,
  head_branch: "main",
  created_at: slot,
  display_title: "Promote Staging",
  run_started_at: null,
};
const alert = {
  number: 7,
  state: "open",
  labels: [{ name: label }],
  user: { login: "github-actions[bot]" },
  title: `Staging promotion missed at ${friday}`,
};
const copy = { ...alert, number: 8, user: { login: "other" } };
const dryRun = { ...run, display_title: "Promote Staging (dry run)" };

test("creation on main counts even when queued or late, but a dry run never counts", () => {
  assert.equal(promotionAlert(slot, [run], []), null);
  const late = { ...run, created_at: "2026-12-22T15:45Z" };
  assert.equal(promotionAlert(slot, [dryRun, late], []), null);
  const ignored = [
    dryRun,
    { ...run, head_branch: "dev" },
    { ...run, created_at: "2026-12-22T15:16:59Z", run_started_at: slot },
  ];
  assert.deepEqual(promotionAlert(slot, ignored, [copy]), { open: slot });
  assert.equal(promotionAlert(slot, ignored, [copy, alert]), null);
  assert.ok(promote.includes("inputs.dry_run && 'Promote Staging (dry run)'"));
});

test("a manual start after Friday's last slot clears that slot's alert", () => {
  const manual = { ...run, created_at: "2026-12-18T22:05Z" };
  assert.deepEqual(promotionAlert(friday, [manual], [alert]), {
    close: [7],
    runId: 42,
  });
});

test("a Monday start clears Friday's edited alert and ignores unrelated issues", (t) => {
  fixCheckClock(t);
  const monday = promotionSlot("2026-12-21T12:48Z");
  assert.equal(monday, "2026-12-21T12:17:00.000Z");
  const issues = [
    { ...alert, title: `${alert.title} [investigating]` },
    copy,
    { ...alert, number: 9, title: "Unrelated" },
    { ...alert, number: 10, labels: [] },
    { ...alert, number: 11, pull_request: {} },
    { ...alert, number: 12, state: "closed" },
  ];
  const start = { ...run, created_at: monday };
  assert.deepEqual(promotionAlert(monday, [start], issues), {
    close: [7],
    runId: 42,
  });
  const newer = { ...alert, title: `Staging promotion missed at ${slot}` };
  assert.equal(promotionAlert(monday, [start], [newer]), null);
});

test("disabled or held checks make no GitHub calls", async () => {
  for (const flags of [
    { PROMOTE_STAGING_ENABLED: undefined },
    { PROMOTE_STAGING_ENABLED: "false" },
    { PROMOTE_STAGING_HOLD: "true" },
  ]) {
    await checkPromotion({ ...enabled, ...flags }, assert.fail);
  }
});

function fakeCheck({ runs = [[]], issues = [[]], labelStatus = 200 } = {}) {
  const writes = [];
  const fetchImpl = (url, init) => {
    const { pathname, searchParams } = new URL(url);
    const path = pathname.slice("/repos/org/repo".length);
    assert.equal(init.redirect, "manual");
    if (init.method !== "GET") {
      writes.push([init.method, path, JSON.parse(init.body)]);
      return Response.json({}, { status: init.method === "POST" ? 201 : 200 });
    }
    if (path === `/labels/${label}`) {
      return new Response(null, { status: labelStatus });
    }
    const page = Number(searchParams.get("page"));
    const list = (pages, data) => {
      const headers = {};
      if (page < pages.length) {
        const next = new URL(url);
        next.searchParams.set("page", String(page + 1));
        headers.Link = `<${next}>; rel="next"`;
      }
      return Response.json(data, { headers });
    };
    if (path === "/actions/workflows/promote-staging.yml/runs") {
      assert.equal(searchParams.get("branch"), "main");
      return list(runs, { workflow_runs: runs[page - 1] });
    }
    assert.equal(path, "/issues");
    assert.equal(searchParams.get("labels"), label);
    assert.equal(searchParams.get("state"), "open");
    return list(issues, issues[page - 1]);
  };
  return { fetchImpl, writes };
}

test("a miss creates the missing label and one alert with local time and runbook", async (t) => {
  fixCheckClock(t);
  const { fetchImpl, writes } = fakeCheck({
    issues: [[copy]],
    labelStatus: 404,
  });
  await checkPromotion(enabled, fetchImpl);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0].slice(0, 2), ["POST", "/labels"]);
  assert.equal(writes[0][2].name, label);
  assert.deepEqual(writes[1].slice(0, 2), ["POST", "/issues"]);
  const issue = writes[1][2];
  assert.deepEqual(issue.labels, [label]);
  assert.equal(issue.title, `Staging promotion missed at ${slot}`);
  assert.match(issue.body, LOCAL_SLOT);
  assert.ok(
    issue.body.includes(
      "/blob/main/docs/operations/staging-promotion-automation.md"
    )
  );
});

test("two checks for the same missed slot open only one issue", async (t) => {
  fixCheckClock(t);
  const issues = [[]];
  const { fetchImpl, writes } = fakeCheck({ issues });
  await checkPromotion(enabled, fetchImpl);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].slice(0, 2), ["POST", "/issues"]);
  issues[0].push({ ...alert, title: writes[0][2].title });
  await checkPromotion(enabled, fetchImpl);
  assert.equal(writes.length, 1);
});

test("a miss with an open alert on the next page writes nothing", async (t) => {
  fixCheckClock(t);
  const { fetchImpl, writes } = fakeCheck({ issues: [[copy], [alert]] });
  await checkPromotion(enabled, fetchImpl);
  assert.deepEqual(writes, []);
});

test("a real start on page two comments once and closes every open alert", async (t) => {
  fixCheckClock(t);
  const { fetchImpl, writes } = fakeCheck({
    runs: [[dryRun], [run]],
    issues: [[alert, copy], [{ ...alert, number: 9 }]],
  });
  await checkPromotion(enabled, fetchImpl);
  assert.equal(writes.length, 4);
  for (const number of [7, 9]) {
    const path = `/issues/${number}`;
    const comment = writes.find(([, url]) => url === `${path}/comments`);
    assert.equal(comment[0], "POST");
    assert.ok(comment[2].body.includes("/actions/runs/42"));
    assert.deepEqual(
      writes.find(([, url]) => url === path),
      ["PATCH", path, { state: "closed" }]
    );
  }
});

test("GitHub refusals fail the check and never expose the response", async (t) => {
  fixCheckClock(t);
  const forbidden = () => new Response("test-token", { status: 403 });
  await assert.rejects(checkPromotion(enabled, forbidden), {
    message: "GitHub status 403",
  });
  const { fetchImpl, writes } = fakeCheck({ labelStatus: 403 });
  await assert.rejects(checkPromotion(enabled, fetchImpl), {
    message: "GitHub status 403",
  });
  assert.deepEqual(writes, []);
});

const CHECK_PERMISSIONS = /^ {4}permissions:\n((?: {6}.*\n)+)/mu;
const CHECK_TRIGGERS = /^ {2}[\w-]+:/gmu;
const CHECK_RUN = /^ +run: .*$/gmu;
const expression = (name) => `\${{ ${name} }}`;

test("only default-branch dispatches and the three-hourly :48 schedule can check promotions", () => {
  const job = jobKeys(monitor, "check");
  assert.equal(job.if, jobKeys(promote, "promote").if);
  assert.equal(job["timeout-minutes"], "5");
  assert.equal(job.environment, undefined);
  assert.equal(monitor.includes("secrets"), false);
  assert.ok(monitor.includes(`GH_TOKEN: ${expression("github.token")}`));
  assert.ok(monitor.includes(`NOW: ${expression("inputs.now")}`));
  for (const flag of ["PROMOTE_STAGING_ENABLED", "PROMOTE_STAGING_HOLD"]) {
    const value = expression(`vars.${flag}`);
    assert.ok(monitor.includes(`${flag}: ${value}`));
  }
  assert.deepEqual(monitor.match(ACTION_REF), promote.match(ACTION_REF));
  assert.ok(monitor.includes("persist-credentials: false"));
  assert.ok(
    monitor.includes(
      "group: staging-promotion-check\n  cancel-in-progress: false"
    )
  );
  const triggers = monitor.split("\non:\n")[1].split("\n\n")[0];
  assert.deepEqual(triggers.match(CHECK_TRIGGERS), [
    "  schedule:",
    "  workflow_dispatch:",
  ]);
  assert.ok(triggers.includes('cron: "48 */3 * * *"'));
  assert.equal(triggers.match(CRON_LINE).length, 1);
  assert.deepEqual(
    monitor.match(CHECK_RUN).map((line) => line.trim()),
    ["run: node scripts/ops/staging-promotion-check.mjs"]
  );
  assert.ok(monitor.includes("\npermissions: {}\n"));
  assert.equal(
    CHECK_PERMISSIONS.exec(monitor)[1],
    "      contents: read\n      actions: read\n      issues: write\n"
  );
});

test("workflows keep minimal permissions", () => {
  assert.match(promote, PROMOTE_PERMISSIONS);
  assert.equal(topKeys(promote).permissions.includes("issues: write"), false);
  for (const source of [smoke]) {
    assert.match(source, WORKFLOW_PERMISSIONS);
    assert.doesNotMatch(source, CONTENTS_WRITE);
  }
});

test("promotion body lists PRs, migrations and risk:high security sections", () => {
  assert.deepEqual(
    pullNumbers([
      "Merge pull request #12 from a/b",
      "fix: x",
      "Merge pull request #7 from c/d",
    ]),
    [12, 7]
  );
  assert.deepEqual(
    migrationsFromDiff([
      "A\tapps/api/fastapi/src/hr/alembic/versions/rosterrulesets20261031.py",
      "M\tapps/api/fastapi/src/hr/alembic/versions/old.py",
      "A\tdocs/readme.md",
    ]),
    ["rosterrulesets20261031"]
  );
  const body = buildBody({
    date: "2026-11-01",
    sha: "8bef9005c0000",
    migrations: ["rosterrulesets20261031"],
    unlistedCommits: 0,
    pulls: [
      {
        number: 1,
        title: "ci: a",
        labels: [{ name: "area:ci" }, { name: "risk:high" }],
        body: REVIEWED_BODY,
        headRefOid: REVIEWED_SHA,
      },
      { number: 2, title: "feat: b", labels: [{ name: "risk:low" }], body: "" },
      {
        number: 3,
        title: "fix: c",
        labels: [{ name: "risk:high" }],
        body: "none",
      },
    ],
  });
  assert.match(body, BODY_AREA);
  assert.match(body, BODY_PR1);
  assert.match(body, BODY_MIGRATION);
  assert.match(body, BODY_SECURITY_YES);
  assert.match(body, BODY_SECURITY_NO);
  assert.match(body, BODY_AFTER_MERGE);
});

const response = (status, body = "", headers = {}) => ({
  status,
  headers: new Headers(headers),
  text: async () => body,
});
const check = (extra) => ({
  id: "c",
  url: "https://api.staging.barrels.gd/x",
  ...extra,
});

test("smoke check passes and fails on status, body, headers and JSON", async () => {
  const ok = (r) => async () => r;
  assert.equal(
    (await runCheck(check({}), { fetchImpl: ok(response(200)) })).ok,
    true
  );
  assert.equal(
    (await runCheck(check({}), { fetchImpl: ok(response(500)) })).ok,
    false
  );
  const notFound = check({
    expectStatus: [404],
    bodyIncludes: ["Page not found"],
  });
  assert.equal(
    (
      await runCheck(notFound, {
        fetchImpl: ok(response(404, "<h1>Page not found</h1>")),
      })
    ).ok,
    true
  );
  assert.equal(
    (await runCheck(notFound, { fetchImpl: ok(response(404, "oops")) })).ok,
    false
  );
  const headers = check({ headersPresent: ["x-frame-options"] });
  assert.equal(
    (
      await runCheck(headers, {
        fetchImpl: ok(response(200, "", { "x-frame-options": "DENY" })),
      })
    ).ok,
    true
  );
  assert.equal(
    (await runCheck(headers, { fetchImpl: ok(response(200)) })).ok,
    false
  );
  const json = check({ jsonKeys: ["items"] });
  assert.equal(
    (await runCheck(json, { fetchImpl: ok(response(200, '{"items":[]}')) })).ok,
    true
  );
  assert.equal(
    (await runCheck(json, { fetchImpl: ok(response(200, "x")) })).ok,
    false
  );
  const redirect = check({ expectStatus: [307], locationIncludes: "sign-in" });
  assert.equal(
    (
      await runCheck(redirect, {
        fetchImpl: ok(response(307, "", { location: "/sign-in" })),
      })
    ).ok,
    true
  );
  const boom = await runCheck(check({}), {
    fetchImpl: () => Promise.reject(new Error("secret-host")),
  });
  assert.equal(boom.ok, false);
  assert.ok(!boom.detail.includes("secret-host"));
});

const COULD_NOT_ARM_AUTO_MERGE = /Could not arm auto-merge/u;
const COULD_NOT_ARM = /Could not arm/u;

test("smoke refuses non-staging hosts and never leaks credentials", async () => {
  let called = false;
  const result = await runCheck(
    { id: "p", url: "https://api.barrels.gd/" },
    {
      fetchImpl: () => {
        called = true;
        return Promise.resolve(response(200));
      },
    }
  );
  assert.equal(result.ok, false);
  assert.equal(called, false);
  assert.deepEqual(accessHeaders("", ""), {});
  const summary = renderSummary(
    [{ id: "a", name: "A", ok: false, optional: false, detail: "status 500" }],
    { sha: "abcdef0123" }
  );
  assert.match(summary, SMOKE_FAILED);
  assert.ok(!summary.includes("secret-01"));
  assert.equal(failed([{ ok: false, optional: true }]).length, 0);
});

test("smoke sends the Access token, and no password, to staging hosts only", async () => {
  assert.deepEqual(accessHeaders("", "s"), {});
  assert.deepEqual(accessHeaders("id-01", undefined), {});
  const headers = accessHeaders("id-01", "secret-01");
  let seen;
  const fetchImpl = (_url, init) => {
    seen = init.headers;
    return Promise.resolve(response(200));
  };
  await runCheck(check({}), { headers, fetchImpl });
  assert.equal(seen["cf-access-client-id"], "id-01");
  assert.equal(seen["cf-access-client-secret"], "secret-01");
  assert.equal(seen.authorization, undefined);
  seen = undefined;
  for (const url of [
    "https://api.barrels.gd/",
    "https://evil-staging.barrels.gd.example/",
  ]) {
    const refused = await runCheck({ id: "p", url }, { headers, fetchImpl });
    assert.equal(refused.ok, false, url);
  }
  assert.equal(seen, undefined);
});

test("waitForHealthy retries until healthy", async () => {
  let calls = 0;
  const result = await waitForHealthy(check({}), {
    minutes: 1,
    sleep: () => Promise.resolve(),
    fetchImpl: () => Promise.resolve(response(++calls < 3 ? 503 : 200)),
  });
  assert.equal(result.ok, true);
  assert.equal(calls, 3);
});

test("the checks file is valid, staging-only and covers the required areas", () => {
  const config = JSON.parse(read("scripts/ops/staging-smoke.checks.json"));
  const ids = new Set(config.checks.map((c) => c.id));
  assert.equal(ids.size, config.checks.length);
  assert.ok(ids.has(config.waitFor));
  for (const c of config.checks) assert.match(c.url, STAGING_URL);
  for (const id of [
    "api-health",
    "api-ready",
    "weather-alerts",
    "cms-newsletter",
    "notfound-weather",
    "notfound-docs",
    "notfound-bookings",
  ])
    assert.ok(ids.has(id), id);
});

const REQUIRED = ["ci-api.yml", "ci-web.yml", "ci-api-client.yml"];
const RUN_OPEN = /^(\s*)(?:- )?run:/u;

test("CI gate needs the latest run of each workflow to be green", () => {
  assert.equal(
    ciProblem("w", [
      { databaseId: 1, status: "completed", conclusion: "success" },
    ]),
    ""
  );
  assert.notEqual(ciProblem("w", []), "");
  // The promotion PR's own run on the same commit neither blocks nor counts.
  const own = { databaseId: 3, event: "pull_request", status: "in_progress" };
  assert.equal(
    ciProblem("w", [
      own,
      {
        databaseId: 1,
        event: "push",
        status: "completed",
        conclusion: "success",
      },
    ]),
    ""
  );
  assert.equal(
    ciProblem("w", [{ ...own, status: "completed", conclusion: "success" }]),
    "w: no run for this commit yet"
  );
  assert.notEqual(
    ciProblem("w", [
      { databaseId: 1, status: "completed", conclusion: "success" },
      { databaseId: 2, status: "completed", conclusion: "failure" },
    ]),
    ""
  );
  assert.notEqual(
    ciProblem("w", [
      { databaseId: 1, status: "completed", conclusion: "failure" },
      { databaseId: 2, status: "in_progress", conclusion: "" },
    ]),
    ""
  );
  assert.equal(
    ciProblem("w", [
      { databaseId: 1, status: "completed", conclusion: "failure" },
      { databaseId: 2, status: "completed", conclusion: "success" },
    ]),
    ""
  );
  assert.equal(REQUIRED.length, 3);
});

test("the Security review body line counts only for the PR's own head", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";
  const other = "fedcba9876543210fedcba9876543210fedcba98";
  const high = (number, body, headRefOid = sha) => ({
    number,
    title: "t",
    labels: [{ name: "risk:high" }],
    body,
    headRefOid,
  });
  assert.deepEqual(
    missingSecurityReview([
      high(
        1,
        `Summary\n\nSecurity review: no open findings (security-reviewer, ${sha})`
      ),
      high(
        2,
        `security review: no open findings (Claude security-reviewer,${sha.toUpperCase()})\n`
      ),
      // Not a clean pass, a short sha, or only a mention: still missing.
      high(3, `Security review: blocking findings (security-reviewer, ${sha})`),
      high(4, "Security review: no open findings (security-reviewer, 0123456)"),
      high(5, "Needs a Security review: no open findings yet"),
      high(6, `Security review: no open findings (${sha})`),
      // A partial line: anything after the closing bracket is refused.
      high(7, `Security review: no open findings (a, ${sha}) pending re-run`),
      high(8, `Security review: no open findings (a, ${sha}0)`),
      high(9, `Security review: no open findings (a, b, ${sha})`),
      // A review of an older head, or a PR whose head is unknown: missing.
      high(10, `Security review: no open findings (a, ${other})`),
      high(11, `Security review: no open findings (a, ${sha})`, null),
      // The right line among stale ones still counts.
      high(
        12,
        `Security review: no open findings (a, ${other})\nSecurity review: no open findings (a, ${sha})`
      ),
    ]),
    [3, 4, 5, 6, 7, 8, 9, 10, 11]
  );
});

test("a risk:high PR without a Security review line blocks auto-merge", () => {
  const high = (number, body) => ({
    number,
    title: "t",
    labels: [{ name: "risk:high" }],
    body,
    headRefOid: REVIEWED_SHA,
  });
  assert.deepEqual(
    missingSecurityReview([high(1, REVIEWED_BODY), high(2, "none")]),
    [2]
  );
  assert.deepEqual(missingSecurityReview([high(1, REVIEWED_BODY)]), []);
  // A heading alone names no sha, so it no longer counts.
  assert.deepEqual(
    missingSecurityReview([high(3, "## Security review\nok")]),
    [3]
  );
  const body = buildBody({
    date: "d",
    sha: "abcdef0123",
    migrations: [],
    unlistedCommits: 0,
    pulls: [high(2, "none")],
  });
  assert.ok(body.includes("Auto-merge was NOT armed"));
  const clean = buildBody({
    date: "d",
    sha: "abcdef0123",
    migrations: [],
    unlistedCommits: 0,
    pulls: [high(1, REVIEWED_BODY)],
  });
  assert.equal(clean.includes("was NOT armed"), false);
});

test("titles cannot mention people or link issues in the generated body", () => {
  assert.equal(safeTitle("fix @owner closes #5"), "`fix @owner closes #5`");
  assert.equal(safeTitle("a`b"), "`a'b`");
  assert.equal(safeTitle("line1\r\nline2\nline3"), "`line1 line2 line3`");
  const body = buildBody({
    date: "d",
    sha: "abcdef0123",
    migrations: [],
    unlistedCommits: 0,
    pulls: [{ number: 1, title: "ping @owner #9", labels: [], body: "" }],
  });
  assert.ok(body.includes("`ping @owner #9`"));
});

test("workflow trigger and secret hygiene", () => {
  const pipeline = read(".github/workflows/pipeline-staging.yml");
  const triggers = pipeline.split("\nconcurrency:")[0];
  assert.match(triggers, PIPELINE_TRIGGERS);
  const dir = new URL("../../.github/workflows/", import.meta.url);
  for (const file of readdirSync(dir)) {
    const source = readFileSync(new URL(file, dir), "utf8");
    if (file !== "promote-staging.yml") {
      assert.equal(source.includes("PROMOTE_STAGING_TOKEN"), false, file);
    }
    if (
      file === "promote-staging.yml" ||
      file === "staging-promotion-check.yml" ||
      file === "staging-smoke.yml"
    ) {
      assert.equal(source.includes("pull_request_target"), false, file);
      let indent = -1;
      for (const line of source.split("\n")) {
        const open = RUN_OPEN.exec(line);
        if (open) indent = open[1].length;
        else if (
          indent >= 0 &&
          line.trim() &&
          line.length - line.trimStart().length <= indent
        )
          indent = -1;
        if (indent >= 0)
          assert.equal(
            line.includes("github.event."),
            false,
            `${file}: ${line}`
          );
      }
    }
  }
  assert.ok(smoke.includes("event.repository.default_branch"));
});

function jobKeys(source, job) {
  const out = {};
  let inside = false;
  let inJobs = false;
  for (const line of source.split("\n")) {
    if (line.startsWith("jobs:")) inJobs = true;
    else if (inJobs && JOB_LINE.test(line)) inside = line.trim() === `${job}:`;
    else if (inside) {
      const m = KEY_LINE.exec(line);
      if (m) out[m[1]] = m[2];
    }
  }
  return out;
}

function topKeys(source) {
  const out = { permissions: "" };
  const block = PERM_BLOCK.exec(source);
  if (block) out.permissions = block[1];
  return out;
}

test("issues use labels, not fuzzy search", () => {
  assert.ok(smoke.includes("--label staging-smoke"));
  assert.ok(smoke.includes("--label staging-deploy-failed"));
  assert.equal(smoke.includes("--search"), false);
  assert.equal(
    jobKeys(smoke, "smoke").if,
    "github.event_name == 'workflow_dispatch' || github.event.workflow_run.conclusion == 'success'"
  );
  assert.equal(
    jobKeys(smoke, "deploy-failed").if,
    "github.event.workflow_run.conclusion == 'failure'"
  );
});

function fakeGh({
  armed = false,
  failEdit = false,
  securityMissing = false,
  redAfterArm = false,
  ahead = "3",
  openPr = true,
  runningPolls = 0,
  stagingBusy = false,
  smokeBusy = false,
  labels = [{ name: "risk:high" }],
  files = [{ filename: "docs/readme.md" }],
  logLines = [REAL_MERGE],
  mergeOid = MERGE_SHA,
  armFails = [],
} = {}) {
  const calls = [];
  let clock = 0;
  deps.now = () => clock;
  deps.tier = (pages, expected) => prRiskTier(pages, expected).tier;
  deps.sleep = (ms) => {
    calls.push(`sleep ${ms}`);
    clock += ms;
  };
  let runListCalls = 0;
  let revParse = 0;
  let isArmed = false;
  deps.git = (args) => {
    if (args[0] === "rev-list") return ahead;
    if (args[0] === "rev-parse")
      return `sha${++revParse > 1 && redAfterArm ? 2 : 1}`;
    if (args[0] === "log") return logLines.join("\n");
    return "";
  };
  let ciCalls = 0;
  deps.gh = (args) => {
    const line = args.join(" ");
    calls.push(line);
    if (line.startsWith("run list") && STAGING_RUN_QUERY.test(line)) {
      const busy = line.includes("staging-smoke.yml") ? smokeBusy : stagingBusy;
      // Smoke runs report head branch main, so it is queried with --branch main.
      if (line.includes("staging-smoke.yml") && !line.includes("--branch main"))
        return "[]";
      return JSON.stringify(
        busy ? [{ databaseId: 7, status: "in_progress" }] : []
      );
    }
    if (line.startsWith("run list")) {
      runListCalls += 1;
      // Each plan() polls three workflows; the first runningPolls rounds are
      // still running.
      if (Math.ceil(runListCalls / 3) <= runningPolls) {
        return JSON.stringify([
          { databaseId: 1, status: "in_progress", conclusion: "" },
        ]);
      }
      ciCalls += 1;
      const red = redAfterArm && ciCalls > 3;
      return JSON.stringify([
        {
          databaseId: 1,
          status: "completed",
          conclusion: red ? "failure" : "success",
        },
        // The promotion PR's own run, known by its event: it must not hold the cut.
        {
          databaseId: 2,
          ...(line.includes("event") ? { event: "pull_request" } : {}),
          status: "in_progress",
          conclusion: "",
        },
      ]);
    }
    if (line.startsWith("api --paginate --slurp")) {
      if (files === "fail") throw new Error("gh api failed");
      return JSON.stringify([files]);
    }
    if (line.startsWith("pr view 5")) {
      return JSON.stringify({
        number: 5,
        title: "t",
        changedFiles: files === "fail" ? 1 : files.length,
        labels,
        body: securityMissing ? "" : REVIEWED_BODY,
        headRefOid: REVIEWED_SHA,
        state: "MERGED",
        mergeCommit: { oid: mergeOid },
      });
    }
    if (line.includes("autoMergeRequest"))
      return JSON.stringify({
        autoMergeRequest: isArmed || armed ? { x: 1 } : null,
      });
    if (line.startsWith("pr list")) return openPr ? '[{"number":9}]' : "[]";
    if (line.startsWith("pr create")) return "https://github.com/x/y/pull/9";
    if (line.includes("--disable-auto")) {
      isArmed = false;
      return "";
    }
    if (line.includes("--auto")) {
      if (armFails.length > 0) throw new Error(armFails.shift());
      isArmed = true;
      return "";
    }
    if (
      line.startsWith("pr edit") &&
      failEdit &&
      line.includes("--body") &&
      !line.includes("--title")
    )
      throw new Error("edit failed");
    return "";
  };
  return calls;
}
const ENV = { PROMOTE_STAGING_ENABLED: "true", GH_TOKEN: "x" };
function withEnv(fn) {
  const saved = { ...process.env };
  Object.assign(process.env, ENV);
  delete process.env.PROMOTE_STAGING_HOLD;
  delete process.env.DRY_RUN;
  try {
    return fn();
  } finally {
    process.env = saved;
  }
}

test("a cut is skipped while a staging deploy or smoke is running", () => {
  assert.deepEqual(
    busyRuns("x.yml", [
      { databaseId: 1, status: "completed" },
      { databaseId: 2, status: "queued" },
    ]),
    ["x.yml run 2 is queued"]
  );
  const calls = fakeGh({ stagingBusy: true });
  withEnv(() => main());
  assert.equal(
    calls.some((c) => c.startsWith("pr ")),
    false
  );
  assert.equal(
    calls.some((c) => c.startsWith("run list --workflow ci")),
    false
  );
  const smoke = fakeGh({ smokeBusy: true });
  withEnv(() => main());
  assert.equal(
    smoke.some((c) => c.startsWith("pr ")),
    false
  );
  assert.ok(
    smoke.some(
      (c) =>
        c.includes("staging-smoke.yml") &&
        c.includes("--branch main --event workflow_run")
    )
  );
  // Nothing new on dev: no API call at all, not even the busy check.
  const none = fakeGh({ ahead: "0" });
  withEnv(() => main());
  assert.equal(none.length, 0);
  const idle = fakeGh();
  withEnv(() => main());
  assert.ok(idle.some((c) => c.includes("--auto")));
});

test("happy path arms; missing security review never arms", () => {
  let calls = fakeGh();
  withEnv(() => main());
  assert.ok(calls.some((c) => c.includes("--auto")));
  // Each PR's head sha is fetched, so a review line is matched to it.
  assert.ok(
    calls.some((c) => c.startsWith("pr view 5") && c.includes("headRefOid"))
  );
  calls = fakeGh({ securityMissing: true });
  withEnv(() => main());
  assert.equal(
    calls.some((c) => c.includes("--auto")),
    false
  );
  assert.ok(calls.some((c) => c.includes("--disable-auto")));
});

const NOT_ARMED_WITH_AUTO = (calls) => calls.some((c) => c.includes("--auto"));
const HIGH_FILES = [{ filename: ".github/workflows/ci-api.yml" }];

test("a risk:high label removed after merge does not stop the Security review check (#3408)", () => {
  // The label is gone, but the files are high risk and no review line exists.
  let calls = fakeGh({ labels: [], files: HIGH_FILES, securityMissing: true });
  withEnv(() => main());
  assert.equal(NOT_ARMED_WITH_AUTO(calls), false);
  assert.ok(calls.some((c) => c.includes("--disable-auto")));
  // A lower label on a high-risk file list is also raised to high.
  calls = fakeGh({
    labels: [{ name: "risk:low" }],
    files: HIGH_FILES,
    securityMissing: true,
  });
  withEnv(() => main());
  assert.equal(NOT_ARMED_WITH_AUTO(calls), false);
  // With the review line present, the same PR arms.
  calls = fakeGh({ labels: [], files: HIGH_FILES });
  withEnv(() => main());
  assert.equal(NOT_ARMED_WITH_AUTO(calls), true);
});

test("an unlabelled PR, or one whose files cannot be read, counts as high", () => {
  let calls = fakeGh({ labels: [], securityMissing: true });
  withEnv(() => main());
  assert.equal(NOT_ARMED_WITH_AUTO(calls), false);
  calls = fakeGh({
    labels: [{ name: "risk:low" }],
    files: "fail",
    securityMissing: true,
  });
  withEnv(() => main());
  assert.equal(NOT_ARMED_WITH_AUTO(calls), false);
});

test("effectiveRisk takes the higher of label and recomputed tier, and any ambiguity is high", () => {
  assert.equal(effectiveRisk(["risk:low"], "low"), "risk:low");
  assert.equal(effectiveRisk(["risk:standard"], "low"), "risk:standard");
  assert.equal(effectiveRisk(["risk:low"], "standard"), "risk:standard");
  assert.equal(effectiveRisk(["risk:low"], "high"), "risk:high");
  assert.equal(effectiveRisk(["risk:high"], "low"), "risk:high");
  assert.equal(effectiveRisk([], "low"), "risk:high");
  assert.equal(effectiveRisk(["risk:low"], undefined), "risk:high");
  assert.equal(effectiveRisk(["risk:low"], "bogus"), "risk:high");
  assert.equal(effectiveRisk(["risk:weird"], "low"), "risk:high");
  assert.equal(effectiveRisk(["risk:low", "risk:high"], "low"), "risk:high");
});

test("any failure after arming disables auto-merge", () => {
  let calls = fakeGh({ failEdit: true });
  assert.throws(() => withEnv(() => main()), EDIT_FAILED);
  assert.ok(calls.some((c) => c.includes("--disable-auto")));
  calls = fakeGh({ redAfterArm: true });
  withEnv(() => main());
  assert.ok(calls.some((c) => c.includes("--disable-auto")));
});

test("a still-armed PR after disabling fails loudly", () => {
  fakeGh({ armed: true, securityMissing: true });
  assert.throws(() => withEnv(() => main()), STILL_ARMED);
});

test("a backup slot after the PR merged does nothing (dev not ahead)", () => {
  const calls = fakeGh({ ahead: "0" });
  withEnv(() => main());
  assert.deepEqual(
    calls.filter((c) => PR_MUTATION.test(c)),
    []
  );
});

test("a backup slot reuses the open promotion PR and never opens a second", () => {
  const calls = fakeGh({ openPr: true });
  withEnv(() => main());
  assert.equal(
    calls.some((c) => c.startsWith("pr create")),
    false
  );
  assert.ok(calls.some((c) => c.startsWith("pr edit 9")));
  // Arming is idempotent and always pinned to the head it was planned for.
  assert.ok(
    calls
      .filter((c) => c.includes("--auto"))
      .every((c) => c.includes("--match-head-commit sha1"))
  );
});

test("the first slot opens exactly one PR when none exists", () => {
  const calls = fakeGh({ openPr: false });
  withEnv(() => main());
  assert.equal(calls.filter((c) => c.startsWith("pr create")).length, 1);
});

test("a slot waits only for dev CI that is still running, never for a failure", () => {
  assert.equal(onlyPending(["ci-api.yml: latest run still running"]), true);
  assert.equal(onlyPending(["ci-web.yml: no run for this commit yet"]), true);
  assert.equal(
    onlyPending([
      "ci-api.yml: latest run still running",
      "ci-web.yml: latest run is failure",
    ]),
    false
  );
  assert.equal(onlyPending([]), false);
  assert.equal(ciWaitMs({}), 25 * 60_000);
  assert.equal(ciWaitMs({ PROMOTE_CI_WAIT_MINUTES: "0" }), 0);
  assert.equal(ciWaitMs({ PROMOTE_CI_WAIT_MINUTES: "90" }), 35 * 60_000);
  assert.equal(ciWaitMs({ PROMOTE_CI_WAIT_MINUTES: "x" }), 25 * 60_000);
});

test("running dev CI delays the slot until green, then it arms (#2849)", () => {
  const calls = fakeGh({ runningPolls: 2 });
  withEnv(() => main());
  assert.equal(calls.filter((c) => c.startsWith("sleep")).length, 2);
  assert.ok(calls.some((c) => c.includes("--auto")));
});

test("dev CI still running at the deadline skips the slot without a PR", () => {
  const calls = fakeGh({ runningPolls: 1000 });
  withEnv(() => main());
  assert.equal(calls.filter((c) => c.startsWith("sleep")).length, 25);
  assert.deepEqual(
    calls.filter((c) => PR_MUTATION.test(c)),
    []
  );
});

test("a red dev CI never waits", () => {
  const calls = fakeGh({ redAfterArm: false });
  deps.gh = ((inner) => (args) => {
    if (args.join(" ").startsWith("run list")) {
      return JSON.stringify([
        { databaseId: 1, status: "completed", conclusion: "failure" },
      ]);
    }
    return inner(args);
  })(deps.gh);
  withEnv(() => main());
  assert.equal(calls.filter((c) => c.startsWith("sleep")).length, 0);
  assert.equal(
    calls.some((c) => c.includes("--auto")),
    false
  );
});

const commitOf = (line) => parseFirstParent([line])[0];

test("unrecognisedCommits refuses squash, rebase, custom and crafted-subject commits (#3449)", () => {
  const queue = logLine(
    MERGE_SHA,
    [P1, P2],
    `Merge pull request #7 from o/gh-readonly-queue/dev/pr-7-${"e".repeat(40)}`
  );
  const squash = logLine(SQUASH_SHA, [P1], "feat: squashed change (#6)");
  const custom = logLine(
    SQUASH_SHA,
    [P1, P2],
    "Merge branch 'staging' into dev"
  );
  assert.deepEqual(
    unrecognisedCommits(parseFirstParent([REAL_MERGE, queue])),
    []
  );
  assert.equal(
    unrecognisedCommits(
      parseFirstParent([REAL_MERGE, squash, custom, CRAFTED_SQUASH])
    ).length,
    3
  );
});

test("mismatchedMerges needs a MERGED PR whose merge commit is this commit (#3449)", () => {
  const commit = commitOf(REAL_MERGE);
  const ok = new Map([
    [5, { state: "MERGED", mergeCommit: { oid: MERGE_SHA } }],
  ]);
  assert.deepEqual(mismatchedMerges([commit], ok), []);
  for (const bad of [
    { state: "OPEN", mergeCommit: null },
    { state: "MERGED", mergeCommit: { oid: SQUASH_SHA } },
  ]) {
    assert.equal(mismatchedMerges([commit], new Map([[5, bad]])).length, 1);
  }
  assert.equal(mismatchedMerges([commit], new Map()).length, 1);
});

test("a crafted squash subject, a mismatched PR or an odd commit refuses to arm (#3449)", () => {
  const cases = [
    { logLines: [REAL_MERGE, CRAFTED_SQUASH] },
    { logLines: [REAL_MERGE, logLine(SQUASH_SHA, [P1], "feat: squash (#6)")] },
    { mergeOid: SQUASH_SHA },
  ];
  for (const options of cases) {
    const calls = fakeGh(options);
    withEnv(() => main());
    assert.equal(
      NOT_ARMED_WITH_AUTO(calls.filter((c) => !c.includes("--disable-auto"))),
      false
    );
    assert.equal(
      calls.some((c) => PR_CREATE_OR_EDIT.test(c)),
      false
    );
    // An existing promotion PR is disarmed, never left armed.
    assert.ok(calls.some((c) => c.includes("--disable-auto")));
  }
});

test("a real merge is accepted and arms (#3449)", () => {
  const calls = fakeGh();
  withEnv(() => main());
  assert.ok(
    calls.some((c) => c.includes("--auto") && !c.includes("--disable"))
  );
});

test("a red dev CI also disarms an existing promotion PR (#3449)", () => {
  const calls = fakeGh({ runningPolls: 0 });
  const inner = deps.gh;
  deps.gh = (args) =>
    args.join(" ").startsWith("run list")
      ? JSON.stringify([
          { databaseId: 1, status: "completed", conclusion: "failure" },
        ])
      : inner(args);
  withEnv(() => main());
  assert.ok(calls.some((c) => c.includes("--disable-auto")));
});

const GH_FAILED = /gh api failed/u;

test("a failed lookup in plan disarms an existing promotion PR, then fails the run (#3449)", () => {
  const calls = fakeGh({ runningPolls: 0 });
  const inner = deps.gh;
  let failed = false;
  deps.gh = (args) => {
    if (!failed && args.join(" ").startsWith("run list --workflow ci")) {
      failed = true;
      throw new Error("gh api failed");
    }
    return inner(args);
  };
  assert.throws(() => withEnv(() => main()), GH_FAILED);
  assert.ok(calls.some((c) => c.includes("--disable-auto")));
});

test("the tier comes from the rules at the dev tip, not from main (#3449)", () => {
  const pages = [[{ filename: "docs/readme.md" }]];
  const real = (file) =>
    readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  const fakeDev = (script) => {
    deps.git = (args) => {
      const file = args[1].split(":")[1];
      return file.endsWith(".mjs") ? script : real(file);
    };
  };
  const saved = deps.git;
  try {
    fakeDev(real("scripts/guardrails/risk-tier.mjs"));
    assert.equal(devTipTier(pages, 1), "low");
    // A dev tip whose classifier says high wins over main's own rules.
    fakeDev('console.log("risk-tier: high");');
    assert.equal(devTipTier(pages, 1), "high");
    // Unreadable or unparseable dev rules fail closed.
    fakeDev("");
    assert.equal(devTipTier(pages, 1), "high");
    fakeDev('console.log("nonsense");');
    assert.equal(devTipTier(pages, 1), "high");
    deps.git = () => {
      throw new Error("git show failed");
    };
    assert.equal(devTipTier(pages, 1), "high");
  } finally {
    deps.git = saved;
  }
});

test("the dev-tip classifier runs without the token (#3449)", () => {
  const saved = deps.git;
  const savedToken = process.env.GH_TOKEN;
  process.env.GH_TOKEN = "secret-token";
  try {
    deps.git = (args) =>
      args[1].endsWith(".mjs")
        ? "console.log('risk-tier: ' + (process.env.GH_TOKEN ? 'high' : 'low'));"
        : "{}";
    assert.equal(devTipTier([[{ filename: "docs/a.md" }]], 1), "low");
  } finally {
    deps.git = saved;
    if (savedToken === undefined) delete process.env.GH_TOKEN;
    else process.env.GH_TOKEN = savedToken;
  }
});

test("a disarm that also fails is reported, and the original error is rethrown (#3449)", () => {
  fakeGh({ runningPolls: 0 });
  const inner = deps.gh;
  let failed = false;
  deps.gh = (args) => {
    const line = args.join(" ");
    if (!failed && line.startsWith("run list --workflow ci")) {
      failed = true;
      throw new Error("gh api failed");
    }
    if (line.startsWith("pr list")) throw new Error("list failed");
    return inner(args);
  };
  const logged = [];
  const log = console.log;
  console.log = (text) => logged.push(String(text));
  try {
    assert.throws(() => withEnv(() => main()), GH_FAILED);
  } finally {
    console.log = log;
  }
  assert.ok(
    logged.some((l) => l.startsWith("::error::") && l.includes("list failed"))
  );
});

test("arming retries while GitHub says the PR is unstable (#3734)", () => {
  const calls = fakeGh({
    armFails: [
      "GraphQL: Pull request Pull request is in unstable status (enablePullRequestAutoMerge)",
    ],
  });
  withEnv(() => main());
  assert.equal(calls.filter((c) => c.includes("--auto")).length, 2);
  assert.ok(calls.includes("sleep 30000"));
});

test("arming that never works fails the run loudly, with an annotation", () => {
  const unstable = "GraphQL: Pull request is in unstable status";
  fakeGh({ armFails: new Array(10).fill(unstable) });
  const logged = [];
  const log = console.log;
  console.log = (text) => logged.push(String(text));
  try {
    assert.throws(() => withEnv(() => main()), COULD_NOT_ARM_AUTO_MERGE);
  } finally {
    console.log = log;
  }
  assert.ok(logged.some((l) => l.startsWith("::error::Could not arm")));
});

test("a final arming error is not retried", () => {
  const calls = fakeGh({
    armFails: ["GraphQL: Resource not accessible by personal access token"],
  });
  assert.throws(() => withEnv(() => main()), COULD_NOT_ARM);
  assert.equal(calls.filter((c) => c.includes("--auto")).length, 1);
});

test("a clean PR that auto-merge refuses is merged directly", () => {
  const calls = fakeGh({
    armFails: ["GraphQL: Pull request is in clean status"],
  });
  withEnv(() => main());
  assert.ok(
    calls.some((c) => c.startsWith("pr merge 9 --merge --match-head-commit"))
  );
  // A merged PR is not re-checked, edited or re-armed.
  assert.equal(
    calls.some(
      (c) => c.startsWith("pr edit") && c.includes("Auto-merge armed")
    ),
    false
  );
});

test("a missing Security review leaves a warning annotation", () => {
  fakeGh({ securityMissing: true });
  const logged = [];
  const log = console.log;
  console.log = (text) => logged.push(String(text));
  try {
    withEnv(() => main());
  } finally {
    console.log = log;
  }
  assert.ok(logged.some((l) => l.startsWith("::warning::")));
});
