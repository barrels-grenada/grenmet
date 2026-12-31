import "../lib/pin-repo.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import {
  blockers,
  collect,
  mergeOrder,
  parseArgs,
  render,
  run,
} from "./owner-queue.mjs";

const NOW = new Date("2026-12-06T10:00:00Z");
const sha = (c) => c.repeat(40);
const ok = [{ __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" }];
const red = [{ __typename: "CheckRun", status: "COMPLETED", conclusion: "FAILURE" }];

function pr(number, files, extra = {}) {
  const head = sha(String(number % 10));
  return {
    body: `Security review: no open findings (security-reviewer, ${head})`,
    files: files.map((path) => ({ path })),
    headRefOid: head,
    isDraft: false,
    mergeable: "MERGEABLE",
    number,
    statusCheckRollup: ok,
    title: `PR ${number}`,
    ...extra,
  };
}

const HOOK = ".claude/hooks/a.mjs";
const WORKFLOW = "infra/github/rulesets.json";
const ordinary = "apps/web/gms/page.tsx";

function fakeGh(prs) {
  const calls = [];
  const exec = (cmd, args) => {
    calls.push([cmd, ...args]);
    return args[0] === "pr" ? JSON.stringify(prs) : "";
  };
  return { calls, exec };
}

test("an empty queue says so and posts nothing unless asked", () => {
  assert.match(run([], fakeGh([]).exec, NOW), /empty/u);
  const gh = fakeGh([pr(1, [ordinary])]);
  const text = run([], gh.exec, NOW);
  assert.match(text, /empty/u);
  assert.equal(gh.calls.length, 1);
});

test("only PRs touching owner-only paths are queued", () => {
  const queue = collect([pr(1, [ordinary]), pr(2, [HOOK, ordinary])]);
  assert.deepEqual(queue.map((p) => p.number), [2]);
});

test("overlapping PRs sit adjacent and dependencies come first", () => {
  const queue = collect([
    pr(10, [HOOK]),
    pr(11, [WORKFLOW]),
    pr(12, [HOOK, "scripts/ci/x.mjs"]),
    pr(13, [".husky/pre-push"], { body: "Depends on #11" }),
  ]);
  assert.deepEqual(mergeOrder(queue), [10, 12, 11, 13]);
  const dep = collect([
    pr(20, [HOOK], { body: "Depends on #21" }),
    pr(21, [WORKFLOW]),
  ]);
  assert.deepEqual(mergeOrder(dep), [21, 20]);
  const text = render(queue, { now: NOW });
  assert.match(text, /#10 \(1\)/u);
  assert.match(text, /1\. #10/u);
});

test("a missing or stale review line is reported", () => {
  const none = collect([pr(1, [HOOK], { body: "no line" })]);
  assert.deepEqual(blockers(none[0]), ["no Security review line for this head"]);
  const stale = collect([
    pr(2, [HOOK], {
      body: `Security review: no open findings (security-reviewer, ${sha("f")})`,
    }),
  ]);
  assert.equal(stale[0].review, false);
  assert.match(render(stale, { now: NOW }), /MISSING/u);
});

test("red CI and conflicts block a PR", () => {
  const queue = collect([
    pr(1, [HOOK], { statusCheckRollup: red, mergeable: "CONFLICTING" }),
  ]);
  assert.deepEqual(blockers(queue[0]), [
    "CI red (1 failing)",
    "mergeable: CONFLICTING",
  ]);
  assert.match(render(queue, { now: NOW }), /0 ready, 1 blocked/u);
});

test("--post writes one comment and never merges", () => {
  const gh = fakeGh([pr(1, [HOOK])]);
  run(["--post", "2624"], gh.exec, NOW);
  assert.equal(gh.calls.length, 2);
  assert.deepEqual(gh.calls[1].slice(0, 3), ["gh", "issue", "comment"]);
  assert.ok(gh.calls.every((c) => !c.includes("merge")));
});

test("titles cannot ping, hide the table or inject markup", () => {
  const evil = [
    "@octocat and @org/team",
    "<!-- hide",
    "[x](https://example.test) ![i](https://example.test/a.png) <b>",
    "a".repeat(200),
  ];
  const queue = collect(evil.map((title, i) => pr(30 + i, [HOOK], { title })));
  const rows = render(queue, { now: NOW })
    .split("\n")
    .filter((line) => line.startsWith("| #"));
  assert.equal(rows.length, 4);
  assert.match(rows[0], /^\| #30 \| `@octocat and @org\/team` \|/u);
  assert.match(rows[1], /`<!-- hide`/u);
  assert.match(rows[2], /`\[x\]\(https:\/\/example\.test\)/u);
  assert.match(rows[3], /`a{77}\.\.\.`/u);
  const tick = render(collect([pr(40, [HOOK], { title: "a`b" })]), { now: NOW });
  assert.match(tick, /`a'b`/u);
});

test("backslashes in a title cannot swallow the pipe escape", () => {
  const text = render(collect([pr(50, [HOOK], { title: "a\\| b\\" })]), {
    now: NOW,
  });
  const row = text.split("\n").find((line) => line.startsWith("| #50"));
  assert.match(row, /^\| #50 \| `a\\\\\\\| b\\\\` \|/u);
});

test("--repo is not accepted", () => {
  assert.throws(() => parseArgs(["--repo", "evil/repo"]), /unexpected/u);
});

test("bad arguments are refused", () => {
  assert.throws(() => parseArgs(["--post", "x"]), /issue number/u);
  assert.throws(() => parseArgs(["--merge"]), /unexpected/u);
});
