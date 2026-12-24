import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { LIMITS, percentile, run, STEPS, stopReason } from "./staging-load.mjs";

const quiet = {
  elapsedSeconds: 1,
  failures: 0,
  inFlight: 0,
  interrupted: false,
  slowLiveProbes: 0,
  slowStaffProbes: 0,
  times: [],
};
const STEP = [{ perSecond: 50, seconds: 1 }];
const pass = {
  "cf-access-client-id": "id",
  "cf-access-client-secret": "secret",
};
const silent = () => undefined;

test("each limit stops the test", () => {
  assert.equal(stopReason(quiet), null);
  for (const change of [
    { interrupted: true },
    { elapsedSeconds: LIMITS.totalSeconds },
    { failures: LIMITS.failures },
    { inFlight: LIMITS.inFlight },
    { slowStaffProbes: 2 },
    { slowLiveProbes: 2 },
    { times: Array.from({ length: 40 }, () => LIMITS.p95Ms + 1) },
  ])
    assert.ok(stopReason({ ...quiet, ...change }), JSON.stringify(change));
});

test("the steps fit in the time limit", () => {
  const seconds = STEPS.reduce((sum, step) => sum + step.seconds, 0);
  assert.ok(seconds < LIMITS.totalSeconds);
  assert.equal(percentile([5, 1, 4, 2, 3], 0.95), 5);
});

test("the pass goes to staging only, and only pages are read", async () => {
  const calls = [];
  const result = await run({
    fetcher: (url, init) => {
      calls.push({ url, init });
      return Promise.resolve(new Response("ok"));
    },
    headers: pass,
    log: silent,
    steps: STEP,
  });
  assert.equal(result.stopped, null);
  assert.equal(result.steps[0].answers, 50);
  assert.ok(
    calls.some(({ url }) => url.startsWith("https://weather.barrels.gd/"))
  );
  for (const { url, init } of calls) {
    assert.equal(init.method, undefined);
    assert.equal(init.redirect, "manual");
    const staging = new URL(url).host.endsWith(".staging.barrels.gd");
    assert.deepEqual(init.headers, staging ? pass : {}, url);
  }
});

test("it stops soon after the site starts to fail", async () => {
  let calls = 0;
  const result = await run({
    fetcher: (url) => {
      calls += 1;
      const page = url.startsWith("https://weather.staging");
      return Promise.resolve(
        new Response("", { status: page && calls > 10 ? 502 : 200 })
      );
    },
    headers: pass,
    log: silent,
    steps: [{ perSecond: 100, seconds: 5 }],
  });
  assert.ok(result.stopped.includes("failed requests"));
  assert.ok(calls < 60, `${calls} calls`);
});

test("it does not start behind a closed gate", async () => {
  let calls = 0;
  const result = await run({
    fetcher: () => {
      calls += 1;
      return Promise.resolve(new Response(null, { status: 302 }));
    },
    log: silent,
  });
  assert.equal(result.started, false);
  assert.equal(calls, 1);
});

test("without --run it only prints the plan", () => {
  const script = fileURLToPath(new URL("staging-load.mjs", import.meta.url));
  const printed = execFileSync(process.execPath, [script], {
    encoding: "utf8",
  });
  assert.ok(printed.includes("Nothing was sent"));
});
