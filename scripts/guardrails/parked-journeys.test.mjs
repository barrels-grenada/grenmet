import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  judgeRun,
  mayBeParked,
  PARKED_FILE,
  parkedSpecs,
} from "../ops/parked-journeys.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const REVIEW_DATE = /^\d{4}-\d{2}-\d{2}$/u;
const specExists = (spec) => existsSync(join(ROOT, "tests/staging", spec));
const written = JSON.parse(readFileSync(join(ROOT, PARKED_FILE), "utf8"));

// Owner decision, 22 December 2026. Adding a journey here is a second,
// deliberate edit beside the list.
const DECIDED = [
  "bookings-front-door.signed-in.spec.ts",
  "bookings-front-door.spec.ts",
  "events-signed-out.spec.ts",
  "games-bingo.spec.ts",
  "printix-rehearsal.spec.ts",
  "salesbus-today.spec.ts",
  "shopkeeper-sale.spec.ts",
];

test("the written list is valid and holds only the decided journeys", () => {
  const parked = parkedSpecs(JSON.stringify(written), specExists);
  assert.deepEqual([...parked].sort(), DECIDED);
  assert.equal(written.length, DECIDED.length);
});

test("each entry names an issue and a review date", () => {
  for (const entry of written) {
    assert.ok(Number.isInteger(entry.issue), entry.spec);
    assert.match(entry.reviewBy, REVIEW_DATE, entry.spec);
  }
});

const BLOCKING = [
  "gms-admin-signed-out.spec.ts",
  "gms-forecasts-desk.signed-in.spec.ts",
  "gmsdash-public-home.spec.ts",
  "cap-public-alerts.spec.ts",
  "cap-warning-cycle.signed-in.spec.ts",
  "eregister-entry.spec.ts",
  "auth-sign-out.spec.ts",
  "admin-signin.spec.ts",
  "admin-people.signed-in.spec.ts",
  "hr-signed-out.spec.ts",
  "signed-in.spec.ts",
  "account-profile-security.spec.ts",
  "public.spec.ts",
  "aviation-warnings.signed-in.spec.ts",
  "weather-desk.spec.ts",
];

test("only a parked product's journey can be parked; anything else voids the list", () => {
  for (const spec of BLOCKING) {
    assert.equal(mayBeParked(spec), false, spec);
    const list = [...written, { spec, reason: "parked" }];
    assert.equal(parkedSpecs(JSON.stringify(list)).size, 0, spec);
  }
});

test("a list that cannot be trusted parks nothing", () => {
  const unknown = [...written, { spec: "gone.spec.ts", reason: "parked" }];
  for (const text of [
    "",
    "[",
    "[]",
    "{}",
    "null",
    "[null]",
    JSON.stringify([{ spec: "games-bingo.spec.ts" }]),
    JSON.stringify([{ spec: "games-bingo.spec.ts", reason: " " }]),
    JSON.stringify([{ spec: "*", reason: "parked" }]),
  ])
    assert.equal(parkedSpecs(text, specExists).size, 0, text);
  assert.equal(parkedSpecs(JSON.stringify(unknown), specExists).size, 0);
});

const PARKED = new Set(["games-bingo.spec.ts"]);
const run = (tests, extra = {}) =>
  judgeRun({
    status: "failed",
    runError: false,
    failOnFlaky: true,
    parked: PARKED,
    tests,
    ...extra,
  });
const one = (spec, outcome, ran = true) => ({
  title: `${spec} ${outcome}`,
  spec,
  outcome,
  ran,
});
const GAMES = one("games-bingo.spec.ts", "unexpected");
const GMS = one("gms-admin-signed-out.spec.ts", "expected");

test("only a parked failure is downgraded", () => {
  assert.equal(run([GAMES, GMS]).status, "passed");
  assert.deepEqual(run([GAMES, GMS]).warned, [GAMES.title]);
  const flaky = one("games-bingo.spec.ts", "flaky");
  assert.equal(run([flaky, GMS]).status, "passed");
});

test("anything else wrong keeps the run failed", () => {
  const spec = "gms-admin-signed-out.spec.ts";
  for (const other of [
    one(spec, "unexpected"),
    one(spec, "flaky"),
    one(spec, "skipped", false),
  ])
    assert.equal(run([GAMES, other]).status, "failed", other.outcome);
  assert.equal(run([GAMES, GMS], { runError: true }).status, "failed");
  assert.equal(run([GMS]).status, "failed", "no parked cause");
  for (const status of ["interrupted", "timedout"])
    assert.equal(run([GAMES, GMS], { status }).status, status);
  assert.equal(run([GAMES, GMS], { parked: new Set() }).status, "failed");
});
