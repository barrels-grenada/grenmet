import assert from "node:assert/strict";
import test from "node:test";
import {
  openRemark,
  smokeProblem,
  staleProblem,
  toolFiles,
} from "./land-ready-checks.mjs";

const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);
const NOW = Date.parse("2026-12-27T12:00:00Z");
const smoke = (conclusion, hour, status = "completed") => ({
  conclusion,
  status,
  updated_at: `2026-12-27T${hour}:00:00Z`,
});
const comment = (minute, body, extra = {}) => ({
  author_association: "MEMBER",
  body,
  created_at: `2026-12-27T10:${minute}:00Z`,
  html_url: `https://github.com/o/r/pull/1#${minute}`,
  user: { login: "lead", type: "User" },
  ...extra,
});
const record = (heading, verdict, head = HEAD) =>
  `**${heading}**\nReviewer: codex\nHead: ${head}\nVerdict: ${verdict}`;
const CLEAN = record("Fresh-context review", "clean");
const codex = (verdict, head = HEAD, how = "completed") =>
  `**Codex read-only review (fresh context)** at \`${head}\` (base \`${OLD}\`)\n\nReview: ${how}; verdict: ${verdict}.`;
const remark = (issueComments, reviewComments = []) =>
  openRemark({ head: HEAD, issueComments, reviewComments, reviews: [] });

test("smoke: green, or red for less than two hours, lets work through", () => {
  assert.equal(smokeProblem([smoke("success", "08")], NOW), "");
  const short = [smoke("failure", "11"), smoke("success", "08")];
  assert.equal(smokeProblem(short, NOW), "");
  // A run that goes on or was cancelled says nothing.
  const going = [
    smoke(null, "11", "in_progress"),
    smoke("cancelled", "10"),
    smoke("success", "08"),
  ];
  assert.equal(smokeProblem(going, NOW), "");
});

test("smoke: the first red run after the last green one counts", () => {
  const long = [
    smoke("failure", "11"),
    smoke("failure", "09"),
    smoke("success", "08"),
  ];
  assert.ok(smokeProblem(long, NOW).includes("T09:00"));
  // No green run in the list, or no list at all.
  assert.ok(smokeProblem([smoke("failure", "11")], NOW));
  assert.ok(smokeProblem([], NOW));
  assert.ok(smokeProblem(null, NOW));
});

test("a plain comment after the last review waits for a person", () => {
  assert.equal(remark([comment("01", CLEAN)]), "");
  const words = comment("02", "Do not merge this, wait for me");
  assert.ok(remark([comment("01", CLEAN), words]).includes("#02"));
  assert.equal(remark([words, comment("03", CLEAN)]), "");
  // A review of an older head has not read it.
  const old = record("Fresh-context review", "clean", OLD);
  assert.ok(remark([comment("01", CLEAN), words, comment("03", old)]));
});

test("strangers and bots do not hold a PR, an unfinished Codex run neither", () => {
  const stranger = { author_association: "NONE" };
  assert.equal(
    remark([
      comment("01", CLEAN),
      comment("02", "stop", stranger),
      comment("03", codex("approve")),
      comment("04", codex("changes_requested", HEAD, "incomplete")),
      comment("05", codex("changes_requested", OLD)),
    ]),
    ""
  );
});

test("Codex or a cross-family review that is not clean waits", () => {
  const refused = comment("02", codex("changes_requested"));
  assert.ok(remark([comment("01", CLEAN), refused]).includes("Codex"));
  const cross = record("Cross-family review: codex", "blocking finding");
  assert.ok(remark([comment("01", CLEAN), comment("02", cross)]));
  const repaired = record("Cross-family review: codex", "clean");
  assert.equal(
    remark([
      comment("01", CLEAN),
      comment("02", cross),
      comment("03", repaired),
    ]),
    ""
  );
});

test("an inline comment on this head needs an answer", () => {
  const inline = { commit_id: HEAD, id: 7 };
  const reply = { commit_id: HEAD, id: 8, in_reply_to_id: 7 };
  assert.ok(remark([comment("01", CLEAN)], [inline]).includes("inline"));
  assert.equal(remark([comment("01", CLEAN)], [inline, reply]), "");
  assert.equal(remark([comment("01", CLEAN)], [{ commit_id: OLD, id: 9 }]), "");
});

test("the landing tools are found by their imports", () => {
  const files = toolFiles();
  for (const path of [
    "scripts/agents/land.mjs",
    "scripts/agents/gh-as-app",
    "scripts/agents/review-gate.mjs",
    "scripts/ci/ui-smoke/plan.mjs",
    "scripts/guardrails/risk-tier.mjs",
    "scripts/lib/queue-ejection.mjs",
  ])
    assert.ok(files.has(path), path);
});

test("a checkout with other tools than dev, or an unreadable one, stops", () => {
  const git =
    (diff, fetch = 0) =>
    (_command, args) =>
      args[0] === "fetch" ? { status: fetch } : { status: 0, stdout: diff };
  const files = new Set(["scripts/agents/land.mjs"]);
  assert.equal(staleProblem(files, { spawn: git("") }), "");
  const old = git("scripts/agents/land.mjs\n");
  assert.ok(staleProblem(files, { spawn: old }).includes("land.mjs"));
  assert.ok(staleProblem(files, { spawn: git("", 1) }));
});
