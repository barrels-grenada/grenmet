import assert from "node:assert/strict";
import test from "node:test";
import { GRENMET_REPO } from "../lib/repo.mjs";
import { findRecord, formatRecord, MARKER } from "../lib/waiting-record.mjs";
import {
  decideIssue,
  decidePull,
  declare,
  list,
  parseArgs,
  render,
} from "./waiting.mjs";

const NOT_POSTED = /Not posted/u;
const SAME = /already says this/u;
const NOT_OPEN = /not open/u;
const NOTHING = /nothing was declared/u;
const CIRCLE = /#2, which waits for this one/u;
const NOT_FOUND = /404/u;
const DROPPED = /#90 closed without landing/u;
const UNREAD = /Could not be read \(1\)/u;
const REPO_PART = /^repos\/[^/]+\/[^/]+\//u;
const REMOVED = /removed from the merge queue/u;
const THEIRS = /ben declared "owner: /u;
const DONE = /is done; carry on/u;
const MEMBER = /member's own gh login/u;
const DAMAGED = /does not parse/u;
const HEAD = "a".repeat(40);
const OTHER = "b".repeat(40);
const AT = "2026-12-24T12:00:00.000Z";
const NOW = new Date(AT);
const WHY = "Eugine picks the wording";
const record = (extra) => ({
  at: AT,
  by: "ana",
  for: "owner",
  number: 7,
  reason: WHY,
  ...extra,
});
const comment = (body, extra) => ({
  author_association: "MEMBER",
  body,
  created_at: AT,
  id: 1,
  updated_at: AT,
  user: { login: "ana", type: "User" },
  ...extra,
});
const gate = (statuses, verdict = "blocked") => ({
  results: Object.entries(statuses).map(([name, [status, details = []]]) => ({
    details,
    name,
    status,
  })),
  verdict,
});
const who = (facts) =>
  decidePull({ head: HEAD, mergeable: true, ...facts }).who;

test("a pull request waits for whoever has to act next", () => {
  const ci = (status) => ({ ci: [status], "fresh-review": ["PASS"] });
  const cases = [
    ["agent", { gate: gate({ ci: ["FAIL", ["Biome Check: fail"]] }) }],
    ["agent", { gate: gate({ "fresh-review": ["FAIL", ["blocking"]] }) }],
    ["review", { gate: gate({ ci: ["WAIT"], "fresh-review": ["FAIL"] }) }],
    ["ci", { gate: gate(ci("WAIT"), "wait") }],
    ["agent", { gate: gate({ ...ci("WAIT"), "high-risk": ["FAIL"] }) }],
    ["owner", { gate: gate(ci("PASS"), "owner-merge") }],
    ["agent", { gate: gate(ci("PASS"), "merge-ok") }],
    ["ci", { gate: gate(ci("PASS"), "merge-ok"), queue: "in" }],
    ["agent", { gate: gate(ci("PASS"), "merge-ok"), queue: "removed" }],
    ["agent", { gate: gate(ci("PASS"), "merge-ok"), mergeable: false }],
    ["ci", { gate: gate(ci("PASS"), "merge-ok"), mergeable: null }],
    ["agent", { review: "blocking" }],
    ["not stated", { review: "missing" }],
  ];
  for (const [expected, facts] of cases)
    assert.equal(who(facts), expected, JSON.stringify(facts));
});

test("a parked draft is not told to join dev, nor one that lands inside another", () => {
  assert.equal(who({ mergeable: false }), "not stated");
  assert.equal(who({ inside: 9, mergeable: false }), "dependency");
  assert.equal(
    who({ gate: gate({ ci: ["PASS"] }), inside: 9, mergeable: false }),
    "dependency"
  );
  assert.equal(
    who({ gate: gate({ ci: ["PASS"] }), inside: 9, queue: "removed" }),
    "agent",
    "leaving the queue is not hidden by the branch above"
  );
  assert.equal(
    who({ gate: gate({ "fresh-review": ["FAIL"] }), inside: 9 }),
    "review",
    "a lower part that can land on its own keeps its own answer"
  );
});

test("a declared reason holds until GitHub shows it is settled", () => {
  const on = record({ for: "dependency", on: 9 });
  assert.equal(
    who({ mergeable: false, record: record() }),
    "owner",
    "a declared wait explains the conflict"
  );
  assert.equal(who({ dependency: "open", record: on }), "dependency");
  const landed = decidePull({
    dependency: "done",
    mergeable: true,
    record: on,
  });
  assert.deepEqual(landed, { who: "agent", why: "#9 is done; carry on" });
  assert.equal(decideIssue({ dependency: "done", record: on }).who, "agent");
  assert.equal(who({ dependency: "dropped", record: on }), "agent");
  assert.equal(
    decideIssue({ record: record({ for: null }) }).who,
    "not stated"
  );
  assert.equal(decideIssue({ record: record() }).why, WHY);
  const note = record({ for: "agent" });
  assert.equal(decideIssue({ inside: 9, record: note }).who, "dependency");
  const moved = decidePull({
    head: HEAD,
    mergeable: true,
    record: record({ head: OTHER }),
  });
  assert.equal(moved.why, `${WHY} (said before the latest push)`);
});

test("an agent's own note gives way to a push and to the landing gate", () => {
  const note = record({ for: "agent", head: HEAD, reason: "repair the test" });
  const green = gate({ ci: ["PASS"], "fresh-review": ["FAIL"] });
  assert.equal(decidePull({ head: HEAD, record: note }).why, "repair the test");
  assert.equal(who({ head: OTHER, record: note }), "not stated");
  assert.equal(who({ gate: green, record: note }), "review");
  assert.equal(
    who({ inside: 9, record: note }),
    "agent",
    "work owed here is not hidden by another pull request"
  );
});

test("a stranger's branch is never something to repair or run", () => {
  const fork = { fork: true, gate: gate({ ci: ["FAIL"] }), mergeable: false };
  const note = record({ for: "agent" });
  assert.equal(who({ ...fork, review: "missing" }), "review");
  assert.equal(who({ ...fork, record: note, review: "missing" }), "review");
  assert.equal(who({ ...fork, review: "blocking" }), "outside");
  assert.equal(who({ ...fork, review: null }), "owner");
  assert.equal(who({ ...fork, record: record(), review: "missing" }), "owner");
});

test("only a member's own record counts, and the newest one", () => {
  const body = formatRecord(record());
  const later = formatRecord(record({ reason: "later" }));
  const crlf = body.replaceAll("\n", "\r\n");
  for (const text of [body, crlf])
    assert.deepEqual(findRecord([comment(text)], 7).record, record());
  assert.equal(
    findRecord(
      [
        comment(later, { id: 2, updated_at: "2026-12-24T13:00:00Z" }),
        comment(body),
      ],
      7
    ).record.reason,
    "later"
  );
  for (const extra of [
    { author_association: "NONE" },
    { author_association: "CONTRIBUTOR" },
    { user: { login: "x[bot]", type: "Bot" } },
    { body: `> quoted\n${body}` },
  ])
    assert.equal(findRecord([comment(body, extra)], 7), null);
  assert.equal(findRecord([comment(body)], 8).record, null, "another number's");
  assert.equal(findRecord([comment(`${MARKER}\nbroken`)], 7).record, null);
});

test("a record is refused when it is incomplete or could do harm in public", () => {
  for (const extra of [
    { for: "nobody" },
    { for: "dependency" },
    { for: "dependency", on: 7 },
    { on: 9 },
    { reason: "" },
    { reason: "ask @ana" },
    { reason: "a\nb" },
    { reason: "\u001b[2J" },
    { reason: "\u202e" },
    { reason: "land \u{e0041} now" },
    { reason: "a\u2060b" },
    { reason: "a\ufe01b" },
    { reason: "a\u{e0101}b" },
    { reason: "x".repeat(201) },
    { reason: "<!-- x" },
    { extra: 1 },
  ])
    assert.throws(
      () => formatRecord(record(extra)),
      Error,
      JSON.stringify(extra)
    );
});

// A `gh` that answers GET calls from a table and records every write.
function fakeGh(answers) {
  const writes = [];
  const execSync = (args, input) => {
    if (args.includes("--method")) {
      writes.push({ args, body: JSON.parse(input).body });
      return '{"html_url":"https://example.test/c"}';
    }
    const path = args[1].replace(REPO_PART, "").split("?")[0];
    if (!(path in answers)) throw new Error(`HTTP 404 ${path}`);
    const data = answers[path];
    return JSON.stringify(args.includes("--slurp") ? [data] : data);
  };
  return { exec: async (args) => execSync(args), execSync, writes };
}

test("set shows the comment first, posts it once and then edits it", () => {
  const wanted = { for: "owner", reason: WHY };
  const answers = {
    "issues/7": { pull_request: {}, state: "open" },
    "issues/7/comments": [],
    "pulls/7": { head: { sha: HEAD } },
    user: { login: "ana" },
  };
  const gh = fakeGh(answers);
  const go = (extra) =>
    declare({
      execSync: gh.execSync,
      now: NOW,
      number: 7,
      post: true,
      wanted,
      ...extra,
    });

  assert.match(go({ post: false }), NOT_POSTED);
  assert.equal(gh.writes.length, 0);

  go();
  assert.ok(gh.writes[0].args.includes("POST"));
  answers["issues/7/comments"] = [comment(gh.writes[0].body, { id: 55 })];

  assert.match(go(), SAME);
  assert.equal(gh.writes.length, 1);

  go({ wanted: { for: null } });
  assert.ok(gh.writes[1].args.includes("PATCH"));
  assert.ok(gh.writes[1].args.some((arg) => arg.endsWith("/comments/55")));

  // Ana's old comment, in which Ben has declared since: GitHub still names Ana.
  answers["issues/7/comments"] = [comment(formatRecord(record({ by: "ben" })))];
  const mine = { wanted: { for: "agent", reason: "mine" } };
  for (const post of [false, true])
    assert.throws(() => go({ ...mine, post }), THEIRS);
  assert.equal(gh.writes.length, 2);
  assert.match(go({ ...mine, replace: true }), THEIRS);
  assert.equal(gh.writes.length, 3);
  assert.equal(findRecord([comment(gh.writes[2].body)], 7).record.by, "ana");

  answers["issues/8"] = { state: "closed" };
  for (const on of [8, 999])
    assert.throws(() => go({ wanted: { for: "dependency", on, reason: "x" } }));
  answers.user = { login: "factory[bot]", type: "Bot" };
  assert.throws(() => go(), MEMBER);
  answers.user = { login: "ana" };
  assert.equal(gh.writes.length, 3);

  answers["issues/7/comments"] = [comment(`${MARKER}\nmy own words`)];
  assert.throws(
    () => go(),
    DAMAGED,
    "words nobody can restore are not replaced"
  );

  answers["issues/7"].state = "closed";
  assert.throws(() => go(), NOT_OPEN);
});

test("clear without a record writes nothing", () => {
  const gh = fakeGh({ "issues/7": { state: "open" }, "issues/7/comments": [] });
  const said = declare({
    execSync: gh.execSync,
    number: 7,
    post: true,
    wanted: { for: null },
  });
  assert.match(said, NOTHING);
  assert.equal(gh.writes.length, 0);
});

const pullOf = (number, sha, extra) => ({
  base: { ref: "dev", repo: { full_name: GRENMET_REPO } },
  draft: true,
  head: { ref: `feat/${number}`, repo: { full_name: GRENMET_REPO }, sha },
  mergeable: true,
  number,
  title: `pull ${number}\u001b[2J`,
  updated_at: AT,
  ...extra,
});
const waitsOn = (number, on) =>
  comment(formatRecord(record({ for: "dependency", number, on })));

test("the list reads each item, names circles and never hides a failed read", async () => {
  const pulls = [pullOf(1, HEAD), pullOf(2, OTHER), pullOf(3, HEAD)];
  const { exec, execSync } = fakeGh({
    issues: [
      { number: 4, title: "issue", updated_at: AT },
      { number: 1, pull_request: {}, title: "a pull", updated_at: AT },
    ],
    "issues/1/comments": [waitsOn(1, 2)],
    "issues/2/comments": [waitsOn(2, 1)],
    "issues/4/comments": [waitsOn(4, 90)],
    "issues/90": { pull_request: { merged_at: null }, state: "closed" },
    pulls,
    "pulls/1": pulls[0],
    "pulls/1/reviews": [],
    "pulls/2": pulls[1],
    "pulls/2/reviews": [],
    "pulls/3": pulls[2],
  });

  const rows = await list({ exec, execSync });

  assert.deepEqual(
    rows.map((row) => [row.number, row.who]),
    [
      [1, "agent"],
      [2, "agent"],
      [3, "unknown"],
      [4, "agent"],
    ]
  );
  assert.match(rows[0].why, CIRCLE);
  assert.match(rows[2].why, NOT_FOUND);
  assert.match(rows[3].why, DROPPED);
  const text = render(rows, NOW.getTime());
  assert.ok(!text.includes("\u001b"));
  assert.match(text, UNREAD);
});

test("a ready pull request gets the gate's answer and holds what it contains", async () => {
  const lower = pullOf(1, HEAD);
  const ready = { draft: false, state: "open" };
  const upper = pullOf(2, OTHER, {
    ...ready,
    body: "Closes #4 <!-- Closes #5 -->",
  });
  const stranger = pullOf(3, "c".repeat(40), {
    ...ready,
    body: "Fixes #5",
    head: {
      ref: "x",
      repo: { full_name: "somebody/grenmet" },
      sha: "c".repeat(40),
    },
  });
  const quiet = (number, sha, commits) => ({
    [`commits/${sha}/check-runs`]: [],
    [`commits/${sha}/status`]: { statuses: [] },
    [`issues/${number}/comments`]: [],
    [`issues/${number}/timeline`]: [
      { created_at: AT, event: "added_to_merge_queue" },
      { created_at: AT, event: "removed_from_merge_queue" },
    ],
    [`pulls/${number}/comments`]: [],
    [`pulls/${number}/commits`]: commits.map((x) => ({
      sha: x,
      commit: { message: "x\n\nFixes #4" },
    })),
    [`pulls/${number}/files`]: [],
    [`pulls/${number}/reviews`]: [],
  });
  const { exec, execSync } = fakeGh({
    ...quiet(2, OTHER, [HEAD, OTHER]),
    // The stranger's branch holds our public commits and must not hide them.
    ...quiet(3, stranger.head.sha, [HEAD]),
    "issues/1/comments": [],
    "issues/4/comments": [],
    "issues/5/comments": [],
    issues: [4, 5].map((number) => ({ number, title: "x", updated_at: AT })),
    pulls: [lower, upper, stranger],
    "pulls/1": lower,
    "pulls/1/reviews": [],
    "pulls/2": upper,
    "pulls/3": stranger,
  });

  const rows = await list({ exec, execSync });

  assert.deepEqual(
    rows.map((row) => [row.number, row.who, row.on]),
    [
      [1, "dependency", 2],
      [2, "agent", null],
      [3, "review", null],
      [4, "dependency", 2],
      [5, "not stated", null],
    ]
  );
  assert.match(rows[1].why, REMOVED);
});

test("only a change that reached dev settles a dependency", async () => {
  const ended = {
    11: { state_reason: "duplicate" },
    12: { pull_request: { merged_at: AT } },
    13: { pull_request: { merged_at: AT } },
    14: { state_reason: "completed" },
  };
  const numbers = Object.keys(ended).map(Number);
  const answers = {
    issues: numbers.map((on) => ({
      number: on + 10,
      title: "x",
      updated_at: AT,
    })),
    pulls: [],
    "pulls/12": { base: { ref: "feat/x" } },
    "pulls/13": { base: { ref: "dev" } },
  };
  for (const on of numbers) {
    answers[`issues/${on}`] = { state: "closed", ...ended[on] };
    answers[`issues/${on + 10}/comments`] = [waitsOn(on + 10, on)];
  }
  const rows = await list(fakeGh(answers));
  assert.deepEqual(
    rows.map((row) => DONE.test(row.why)),
    [false, false, true, true]
  );
});

test("a branch above that waits for the one it contains is no circle", async () => {
  const lower = pullOf(1, HEAD);
  const upper = pullOf(2, OTHER, { draft: false });
  const { exec, execSync } = fakeGh({
    issues: [],
    "issues/1/comments": [],
    "issues/2/comments": [waitsOn(2, 1)],
    "issues/2/timeline": [],
    pulls: [lower, upper],
    "pulls/1": lower,
    "pulls/1/reviews": [],
    "pulls/2": upper,
    "pulls/2/commits": [{ sha: HEAD }],
    "pulls/2/comments": [],
    "pulls/2/files": [],
    "pulls/2/reviews": [],
    [`commits/${OTHER}/check-runs`]: [],
    [`commits/${OTHER}/status`]: {},
  });
  const rows = await list({ exec, execSync });
  assert.deepEqual(
    rows.map((row) => row.who),
    ["dependency", "dependency"]
  );
});

test("arguments", () => {
  assert.deepEqual(parseArgs([]), { command: "list", json: false });
  assert.deepEqual(
    parseArgs([
      "set",
      "#7",
      "--for",
      "dependency",
      "--on",
      "9",
      "--reason",
      "x",
    ]),
    {
      command: "set",
      number: 7,
      post: false,
      replace: false,
      wanted: { for: "dependency", on: 9, reason: "x" },
    }
  );
  for (const bad of [
    ["7"],
    ["set"],
    ["set", "7"],
    ["set", "7", "--for", "ci"],
    ["set", "7", "--for"],
    ["clear", "7", "--reason", "x"],
  ])
    assert.throws(() => parseArgs(bad), Error, bad.join(" "));
});
