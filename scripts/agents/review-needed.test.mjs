import assert from "node:assert/strict";
import test from "node:test";
import { REPO } from "./review-gate.mjs";
import { reviewRequest, run } from "./review-needed.mjs";

const HEAD = "a".repeat(40);
const NOW = Date.parse("2026-12-27T12:00:00Z");
const CHECKS = ["CI Success", "Build Web Apps"];

const record = (reviewer, { head = HEAD, verdict = "clean", by } = {}) => ({
  author_association: by ?? "MEMBER",
  body: `**Fresh-context review**\nReviewer: ${reviewer}\nHead: ${head}\nVerdict: ${verdict}`,
  created_at: "2026-12-27T09:00:00Z",
  user: { login: "someone" },
});
const passed = (name, completed = "2026-12-27T04:00:00Z") => ({
  completed_at: completed,
  conclusion: "success",
  name,
  started_at: "2026-12-27T03:50:00Z",
  status: "completed",
});
const data = (extra = {}) => ({
  checkRuns: CHECKS.map((name) => passed(name)),
  head: HEAD,
  issueComments: [],
  number: 7,
  pull: { labels: [{ name: "risk:standard" }], title: "a change" },
  required: CHECKS,
  reviews: [],
  statuses: [],
  ...extra,
});

test("a green head without records asks for both reviewers and says how long it waits", () => {
  const request = reviewRequest(data(), NOW);
  assert.deepEqual(request.missing, ["code-reviewer", "security-reviewer"]);
  assert.equal(request.head, HEAD);
  assert.equal(request.hours, 8);
  assert.equal(request.opposing, false);
});

test("only a member's record for this head counts, whatever its verdict", () => {
  const missing = (comments) =>
    reviewRequest(data({ issueComments: comments }), NOW)?.missing;
  assert.deepEqual(
    missing([record("code-reviewer", { verdict: "2 blocking findings" })]),
    ["security-reviewer"]
  );
  assert.equal(
    missing([record("code-reviewer"), record("security-reviewer")]),
    undefined
  );
  const old = record("code-reviewer", { head: "b".repeat(40) });
  const stranger = record("security-reviewer", { by: "NONE" });
  assert.equal(missing([old, stranger]).length, 2);
});

test("a head with running or red checks is not ready for a reviewer", () => {
  const red = { ...passed("CI Success"), conclusion: "failure" };
  const running = {
    ...passed("CI Success"),
    completed_at: null,
    conclusion: null,
    status: "in_progress",
  };
  for (const check of [red, running])
    assert.equal(
      reviewRequest(
        data({ checkRuns: [check, passed("Build Web Apps")] }),
        NOW
      ),
      null
    );
});

/** The whole command over `pulls`; `loads` answers per number. */
function list(pulls, { argv = [], loads = {} } = {}) {
  const lines = [];
  const paths = [];
  const exitCode = run(argv, {
    api: (path) => {
      paths.push(path);
      return pulls;
    },
    load: (number) => {
      const answer = loads[number] ?? data({ number });
      if (answer instanceof Error) throw answer;
      return answer;
    },
    log: (line) => lines.push(line),
    now: () => NOW,
  });
  return { exitCode, paths, text: lines.join("\n") };
}
const pull = (number, extra = {}) => ({
  body: "",
  head: { repo: { full_name: REPO } },
  labels: [],
  number,
  user: { type: "User" },
  ...extra,
});

test("drafts and the factory's own PRs are listed; forks, other bots and held PRs are not; the longest wait is first", () => {
  const later = CHECKS.map((name) => passed(name, "2026-12-27T11:00:00Z"));
  const { exitCode, text } = list(
    [
      pull(1),
      pull(2, { draft: true }),
      pull(3, { head: { repo: { full_name: "other/fork" } } }),
      pull(4, { head: { repo: null } }),
      pull(5, { user: { type: "Bot" } }),
      pull(6, { labels: [{ name: "hold" }] }),
      pull(7, { user: { login: "barrels-factory[bot]", type: "Bot" } }),
    ],
    { loads: { 1: data({ checkRuns: later, number: 1 }) } }
  );
  assert.equal(exitCode, 0);
  assert.deepEqual(
    text.split("\n").map((line) => line.split(" ")[0]),
    ["#2", "#7", "#1"]
  );
});

test("a PR that cannot be read is named and the others are still listed", () => {
  const { exitCode, text } = list([pull(1), pull(2)], {
    loads: { 1: new Error("HTTP 502") },
  });
  assert.equal(exitCode, 1);
  assert.ok(text.includes("#2 "));
  assert.ok(text.includes("#1 not read: HTTP 502"));
});

test("--json gives the same list; an empty list says so; other arguments stop", () => {
  const parsed = JSON.parse(list([pull(1)], { argv: ["--json"] }).text);
  assert.equal(parsed.requests[0].number, 1);
  assert.ok(list([]).text.startsWith("No open pull request"));
  assert.throws(() => list([], { argv: ["--apply"] }));
});
