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
let ready = false;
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

const isStagingPage = (url) =>
  new URL(url).host === "weather.staging.barrels.gd";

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
  assert.equal(result.steps[0].pagesPerSecond, 40);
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

test("an older release is tested without the address it lacks", async () => {
  const seen = [];
  const result = await run({
    fetcher: (url) => {
      seen.push(url);
      const status = url.endsWith("/version") ? 404 : 200;
      return Promise.resolve(new Response("", { status }));
    },
    log: silent,
    steps: STEP,
  });
  assert.equal(result.stopped, null);
  assert.equal(result.steps[0].failures, 0);
  // The 40 pages of a release that has it, not 50.
  assert.equal(result.steps[0].answers, 40);
  assert.deepEqual(result.paths, ["/", "/alerts", "/", "/weather"]);
  assert.equal(seen.filter((url) => url.endsWith("/version")).length, 1);
});

test("a page that can't read the warnings is a failure, also with status 200", async () => {
  const PART = '<!--$!--><template data-dgst="';
  for (const [body, stopped] of [
    ["<span>Alerts unavailable</span>", true],
    [`${PART}123"></template>`, true],
    [`${PART}BAILOUT_TO_CLIENT_SIDE_RENDERING"></template>`, false],
  ]) {
    const result = await run({
      fetcher: async () => new Response(body),
      log: silent,
      steps: STEP,
    });
    assert.equal(Boolean(result.stopped), stopped, body);
  }
});

test("it stops soon after the site starts to fail", async () => {
  let calls = 0;
  const result = await run({
    fetcher: (url) => {
      calls += 1;
      const page = isStagingPage(url);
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

test("failures in the last answers of a step count", async () => {
  const result = await run({
    fetcher: async (url) => {
      const page = isStagingPage(url);
      if (page && ready)
        await new Promise((resolve) => setTimeout(resolve, 300));
      const status = page && ready ? 502 : 200;
      if (url.endsWith("/version")) ready = true;
      return new Response("", { status });
    },
    log: silent,
    steps: [{ perSecond: 200, seconds: 0.15 }],
  });
  assert.equal(result.steps[0].carried, false);
});

test("Ctrl+C cuts off what is under way", async () => {
  const stop = new AbortController();
  let calls = 0;
  const begun = performance.now();
  const result = await run({
    fetcher: (_url, { signal }) => {
      calls += 1;
      if (calls <= 4) return Promise.resolve(new Response(""));
      setTimeout(() => stop.abort(), 100);
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
      });
    },
    log: silent,
    signal: stop.signal,
    steps: STEP,
  });
  assert.equal(result.stopped, "stopped by hand");
  assert.ok(performance.now() - begun < 2000);
});

test("Ctrl+C also ends the opening checks", async () => {
  const stop = new AbortController();
  let calls = 0;
  const result = await run({
    fetcher: (_url, { signal }) => {
      calls += 1;
      setTimeout(() => stop.abort(), 50);
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
      });
    },
    log: silent,
    signal: stop.signal,
  });
  assert.equal(result.started, false);
  assert.equal(result.stopped, "stopped by hand");
  assert.equal(calls, 1);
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
