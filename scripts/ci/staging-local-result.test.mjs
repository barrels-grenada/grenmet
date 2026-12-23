import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { formatHead } from "../../tests/staging/safe-list-reporter.ts";
import {
  annotation,
  failedSetup,
  judge,
  readLog,
  summary,
} from "./staging-local-result.mjs";

const TIME_LIMIT = /the time limit was reached/u;
const UP = "== [455s] tests/staging against the local stack";
const ALL_PASSED = /all journeys passed/u;
const NOTICE = /^::notice /u;
const WARNING = /^::warning /u;
const NOT_STARTED =
  /the stack did not start \(last step: disposable PostgreSQL\), so no journey ran/u;
const NO_PHASE = /the stack did not start, so no journey ran/u;
const FIRST_LINE = /^### (PASSED|FAILED|DID NOT RUN): /u;

test("all journeys passing is PASSED", () => {
  const log = `${UP}\nok [local] local > a.spec.ts > one\nskipped [local] local > b.spec.ts > two\n`;
  const judged = judge(log, 0);
  assert.equal(judged.result, "PASSED");
  assert.match(judged.headline, ALL_PASSED);
  assert.match(annotation(judged), NOTICE);
  // A journey that starts to skip itself is named, not only counted.
  assert.ok(summary(judged).includes("- local > b.spec.ts > two"));
});

test("a failed journey is FAILED and named once, retries folded in", () => {
  const log = [
    UP,
    "failed [local] local > a.spec.ts > sign out",
    "failed [local] local > a.spec.ts > sign out (retry #1)",
    "failed [local] local > a.spec.ts > sign out (retry #2)",
    "ok [local] local > b.spec.ts > fine",
  ].join("\n");
  const judged = judge(log, 1);
  assert.equal(judged.result, "FAILED");
  assert.deepEqual(judged.titles, ["local > a.spec.ts > sign out"]);
  assert.match(annotation(judged), WARNING);
  assert.ok(summary(judged).includes("- local > a.spec.ts > sign out"));
});

test("a journey that passed only after a retry is still FAILED", () => {
  const log = `${UP}\nfailed [local] local > a.spec.ts > flaky\nok [local] local > a.spec.ts > flaky (retry #1)\n`;
  const judged = judge(log, 1);
  assert.equal(judged.result, "FAILED");
  assert.equal(readLog(log).passed, 0);
});

test("a stack that did not start is DID NOT RUN, never PASSED", () => {
  const log = "== [0s] disposable PostgreSQL\nThe API did not become ready.\n";
  for (const status of [0, 1]) {
    const judged = judge(log, status);
    assert.equal(judged.result, "DID NOT RUN", String(status));
    assert.match(judged.headline, NOT_STARTED);
  }
  assert.match(judge("no phase line\n", 1).headline, NO_PHASE);
  // No status: the run step was cut off while the stack was still being built.
  const cut = judge(log, undefined);
  assert.equal(cut.result, "DID NOT RUN");
  assert.match(cut.headline, TIME_LIMIT);
});

test("no log at all is DID NOT RUN", () => {
  assert.equal(judge(undefined, undefined).result, "DID NOT RUN");
  assert.equal(judge("", 0).result, "DID NOT RUN");
});

test("a started stack with no journey result is DID NOT RUN", () => {
  assert.equal(judge(`${UP}\n`, 1).result, "DID NOT RUN");
  assert.equal(judge(`${UP}\n`, 0).result, "DID NOT RUN");
});

test("a run-level error after passing journeys is FAILED, not PASSED", () => {
  const judged = judge(`${UP}\nok [local] local > a.spec.ts > one\n`, 1);
  assert.equal(judged.result, "FAILED");
});

test("the first line of the summary is always one of the three results", () => {
  const cases = [
    judge(`${UP}\nok [local] local > a > b\n`, 0),
    judge(`${UP}\nfailed [local] local > a > b\n`, 1),
    judge("", undefined),
  ];
  for (const judged of cases)
    assert.match(summary(judged).split("\n")[0], FIRST_LINE);
});

test("a long list of failures is cut", () => {
  const log = [
    UP,
    ...Array.from({ length: 40 }, (_, i) => `failed [local] local > s > j${i}`),
  ].join("\n");
  const text = summary(judge(log, 1));
  assert.ok(text.includes("and 15 more"));
  assert.equal(annotation(judge(log, 1)).split("%0A").length, 11);
});

const SETUP_NAMED = /set-up step "install uv" failed/u;

test("a run cut off by its time limit is never PASSED", () => {
  const cut = `${UP}\nok [local] local > a.spec.ts > one\nok [local] local > a.spec.ts > two\n`;
  const judged = judge(cut, undefined);
  assert.equal(judged.result, "FAILED");
  assert.match(judged.headline, TIME_LIMIT);
  const failing = `${cut}failed [local] local > b.spec.ts > bad\n`;
  assert.equal(judge(failing, undefined).result, "FAILED");
  assert.deepEqual(judge(failing, undefined).titles, [
    "local > b.spec.ts > bad",
  ]);
  const none = judge(`${UP}\n`, undefined);
  assert.equal(none.result, "DID NOT RUN");
  assert.match(none.headline, TIME_LIMIT);
});

test("a failed set-up step is named and the result is DID NOT RUN", () => {
  assert.deepEqual(
    failedSetup("node=failure chromium=skipped uv=success cache=cancelled"),
    ["node", "cache"]
  );
  assert.deepEqual(failedSetup(""), []);
  const judged = judge(undefined, undefined, ["install uv"]);
  assert.equal(judged.result, "DID NOT RUN");
  assert.match(judged.headline, SETUP_NAMED);
  // Even with a log that looks like a pass, a failed set-up step wins.
  assert.equal(
    judge(`${UP}\nok [local] a > b\n`, 0, ["node"]).result,
    "DID NOT RUN"
  );
});

const PHASE_CALL = /^phase "(tests\/staging against the local stack)"$/mu;

test("the parser reads the phase line the script prints", () => {
  const script = readFileSync("scripts/testing/staging-local.sh", "utf8");
  const phase = PHASE_CALL.exec(script)?.[1];
  assert.ok(
    phase,
    "staging-local.sh no longer has the phase before Playwright"
  );
  // phase() prints "== [<seconds>s] <text>"; the parser must still start from it.
  assert.equal(readLog(`== [455s] ${phase}`).stackStarted, true);
});

test("the parser reads the line the staging reporter prints for each result", () => {
  const attempt = { errors: [], project: "local", retry: 0, title: "a > b" };
  for (const status of [
    "passed",
    "failed",
    "timedOut",
    "interrupted",
    "skipped",
  ]) {
    const line = formatHead({ ...attempt, status });
    const seen = readLog(`${UP}\n${line}\n`);
    const counted = seen.passed + seen.skipped.length + seen.failed.length;
    assert.equal(counted, 1, `${status}: "${line}"`);
  }
  const retried = formatHead({ ...attempt, status: "failed", retry: 2 });
  assert.deepEqual(readLog(`${UP}\n${retried}\n`).failed, ["a > b"]);
});
