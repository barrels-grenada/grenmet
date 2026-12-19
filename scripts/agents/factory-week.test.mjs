import assert from "node:assert/strict";
import test from "node:test";
import { GRENMET_REPO } from "../lib/repo.mjs";
import {
  isoWeek,
  parseArgs,
  prRecord,
  recordTokens,
  revertedPrs,
  run,
  summarise,
} from "./factory-week.mjs";
import { formatRecord } from "./run-record.mjs";

const BAD_DATE = /YYYY-MM-DD/u;
const COULD_NOT_LIST = /could not list/u;
const OWNER = GRENMET_REPO.split("/")[0].toLowerCase();
const HEAD = "b".repeat(40);

const record = (pr, extra = {}) => ({
  browser_check: false,
  ci_rounds: 0,
  head: HEAD,
  kind: "pr",
  pr,
  review_rounds: 0,
  wall_seconds: 60,
  ...extra,
});
const pull = (number, rec, login = OWNER, title = `work ${number}`) => ({
  body: "",
  comments: rec
    ? [{ author: { login }, body: formatRecord(rec) }]
    : [{ author: { login: "x" }, body: "hello" }],
  number,
  title,
});

test("parseArgs defaults to seven days ago and rejects bad dates", () => {
  const now = new Date("2026-12-06T12:00:00Z");
  assert.equal(parseArgs([], now).since, "2026-11-29");
  assert.equal(
    parseArgs(["--since", "2026-12-01", "--write"], now).write,
    true
  );
  assert.throws(() => parseArgs(["--since", "yesterday"], now), BAD_DATE);
});

test("isoWeek labels dates", () => {
  assert.equal(isoWeek(new Date("2026-12-06T00:00:00Z")), "2026-W49");
  assert.equal(isoWeek(new Date("2027-01-01T00:00:00Z")), "2026-W53");
});

const TRUSTED = new Set([OWNER]);

test("prRecord trusts listed authors and counts the skipped ones", () => {
  assert.equal(prRecord(pull(1, record(1), OWNER), TRUSTED).record.pr, 1);
  const stranger = prRecord(pull(1, record(1), "intruder"), TRUSTED);
  assert.equal(stranger.record, undefined);
  assert.equal(stranger.skipped, 1);
  assert.equal(prRecord(pull(2, record(1)), TRUSTED).record, undefined);
});

test("parseArgs reads --trust", () => {
  assert.deepEqual(parseArgs(["--trust", "A,b"]).trust, ["a", "b"]);
});

test("recordTokens sums roles and leaves unrecorded as undefined", () => {
  assert.equal(recordTokens(record(1)), undefined);
  assert.equal(
    recordTokens(
      record(1, {
        roles: [
          { model: "m", role: "a", total_tokens: 100 },
          { input_tokens: 20, model: "m", output_tokens: 5, role: "b" },
          { model: "m", role: "c" },
        ],
      })
    ),
    125
  );
});

const MERGE_SHA = "d".repeat(40);
const merged = [
  { mergeCommit: { oid: MERGE_SHA }, number: 10, title: "feat: ten" },
  { mergeCommit: { oid: "e".repeat(40) }, number: 11, title: "fix: eleven" },
  { mergeCommit: null, number: 12, title: "Revert to the old layout" },
  { mergeCommit: null, number: 13, title: "chore: thirteen" },
];

test("revertedPrs matches own number, exact title or merge commit only", () => {
  const { named, unmatched } = revertedPrs(
    [
      { body: `Reverts ${GRENMET_REPO}#10`, subject: 'Revert "x"' },
      { body: "", subject: 'Revert "fix: eleven"' },
      { body: `This reverts commit ${MERGE_SHA}.`, subject: 'Revert "y"' },
      { body: "", subject: 'Revert "Merge pull request #13 from a/b"' },
      { body: "", subject: 'Revert "something else (see #999)"' },
      { body: "mentions #12 in passing", subject: 'Revert "unknown"' },
    ],
    merged
  );
  assert.deepEqual([...named].sort(), [10, 11, 13]);
  assert.equal(unmatched, 2);
});

test("a title like Revert to ... is ordinary work, not a revert", () => {
  const pulls = [
    {
      body: "",
      comments: [],
      mergeCommit: null,
      number: 12,
      title: "Revert to the old layout",
    },
  ];
  const result = summarise(pulls, [], TRUSTED);
  assert.equal(result.merged, 1);
});

test("summarise computes the rates and counts PRs without records", () => {
  const pulls = [
    pull(
      1,
      record(1, {
        browser_check: true,
        roles: [{ model: "m", role: "b", total_tokens: 1000 }],
      })
    ),
    pull(2, record(2, { ci_rounds: 2, review_rounds: 1 })),
    pull(3, undefined),
    { ...pull(4, undefined, "x", 'Revert "work 2"'), body: "" },
  ];
  const result = summarise(pulls, [], TRUSTED);
  assert.equal(result.merged, 3);
  assert.equal(result.recorded, 2);
  assert.equal(result.noRecord, 1);
  assert.equal(result.firstPass, 1);
  assert.equal(result.browserChecked, 1);
  assert.equal(result.tokenPrs, 1);
  assert.equal(result.tokensMean, 1000);
  assert.deepEqual(result.reverted, [2]);
  assert.equal(result.rounds["0"], 1);
  assert.equal(result.rounds["2"], 1);
});

test("run prints by default and writes only with --write", () => {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    return {
      status: 0,
      stderr: "",
      stdout: JSON.stringify([pull(1, record(1))]),
    };
  };
  const git = () => ({
    status: 0,
    stdout: 'Revert "work 1"\u001f\u001e\nRevert "nothing"\u001fbody\u001e',
  });
  const out = [];
  const now = new Date("2026-12-06T12:00:00Z");
  run(["--since", "2026-11-29"], { gh, git, now, out: (t) => out.push(t) });
  assert.ok(out[0].includes("Factory report 2026-W49"));
  assert.ok(out[0].includes("not recorded"));
  assert.equal(out.length, 1);
  assert.ok(out[0].includes("reverted: #1"));
  assert.ok(out[0].includes("1 revert(s) named no merged PR"));
  assert.ok(out[0].includes("Records skipped for an untrusted author: 0"));
  assert.ok(out[0].includes("record without tokens"));
  assert.ok(calls[0].includes("merged:>=2026-11-29"));
});

test("run fails clearly when gh cannot list", () => {
  assert.throws(
    () =>
      run([], {
        gh: () => ({ status: 1, stderr: "", stdout: "" }),
        git: () => ({ status: 0, stdout: "" }),
        out: () => undefined,
      }),
    COULD_NOT_LIST
  );
});
