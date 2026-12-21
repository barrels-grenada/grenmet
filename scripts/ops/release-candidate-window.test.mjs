import assert from "node:assert/strict";
import test from "node:test";
import { decide, markerFor, summarySha } from "./release-candidate-window.mjs";

const TODAY = "2026-12-22";
const A = "a".repeat(40);
const B = "b".repeat(40);
const RE_UNKNOWN = /unknown window/u;
const RE_NOTHING_NEW = /nothing new/u;
const RE_IN_FLIGHT = /being released/u;
const RE_COLLIDE = /collide/u;
const RE_ALREADY = /already posted/u;

const summary = (window, sha) =>
  `${markerFor(TODAY, window)}\n| Staging commit | \`${sha}\` |\n`;

const base = (over = {}) => ({
  window: "afternoon",
  today: TODAY,
  stagingSha: B,
  botBodies: [summary("morning", A)],
  mainPrHeadShas: [],
  openMainPr: false,
  ahead: 3,
  ...over,
});

test("markers differ per window and the morning marker keeps its old form", () => {
  assert.equal(
    markerFor(TODAY, "morning"),
    "<!-- release-candidate-summary:2026-12-22 -->"
  );
  assert.notEqual(markerFor(TODAY, "afternoon"), markerFor(TODAY, "morning"));
  assert.ok(
    !markerFor(TODAY, "afternoon").includes(markerFor(TODAY, "morning"))
  );
});

test("summarySha reads the staging commit row", () => {
  assert.equal(summarySha(summary("morning", A)), A);
  assert.equal(summarySha("no row"), null);
});

test("morning always posts, even with no earlier comment", () => {
  assert.equal(
    decide(base({ window: "morning", botBodies: [] })).action,
    "post"
  );
});

test("a window is posted once per day", () => {
  const r = decide(
    base({ window: "morning", botBodies: [summary("morning", A)] })
  );
  assert.equal(r.action, "skip");
  assert.match(r.reason, RE_ALREADY);
  const r2 = decide(
    base({ botBodies: [summary("morning", A), summary("afternoon", B)] })
  );
  assert.equal(r2.action, "skip");
});

test("afternoon posts when staging moved since the morning", () => {
  assert.equal(decide(base()).action, "post");
});

test("afternoon posts when the morning summary is missing", () => {
  assert.equal(decide(base({ botBodies: [] })).action, "post");
});

test("afternoon skips when staging is the morning sha", () => {
  const r = decide(base({ stagingSha: A }));
  assert.equal(r.action, "skip");
  assert.match(r.reason, RE_NOTHING_NEW);
});

test("afternoon skips when a main PR already carries the staging sha", () => {
  const r = decide(base({ mainPrHeadShas: [B] }));
  assert.equal(r.action, "skip");
  assert.match(r.reason, RE_IN_FLIGHT);
});

test("afternoon skips while any release PR into main is open", () => {
  const r = decide(base({ openMainPr: true }));
  assert.equal(r.action, "skip");
  assert.match(r.reason, RE_COLLIDE);
});

test("afternoon skips when staging is not ahead of production", () => {
  assert.equal(decide(base({ ahead: 0 })).action, "skip");
});

test("yesterday's summaries do not count for today", () => {
  const old = `${markerFor("2026-12-21", "morning")}\n| Staging commit | \`${B}\` |\n`;
  assert.equal(decide(base({ botBodies: [old] })).action, "post");
});

test("an unknown window throws", () => {
  assert.throws(() => decide(base({ window: "evening" })), RE_UNKNOWN);
});
