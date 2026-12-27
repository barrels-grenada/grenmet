import assert from "node:assert/strict";
import test from "node:test";
import { needsLead, parseArgs, run } from "./land-ready.mjs";

const HEAD = "a".repeat(40);
const BOTH = ["code-reviewer", "security-reviewer"];
const pull = (number, extra = {}) => ({
  body: "",
  headRefOid: HEAD,
  isCrossRepository: false,
  isDraft: false,
  labels: [{ name: "risk:standard" }],
  number,
  title: `change ${number}`,
  ...extra,
});
const report = (extra = {}) => ({
  gate: { failures: [], pass: true },
  merge: null,
  paths: { known: true, owner: [], safety: [] },
  risk: { computed: "standard", label: "standard" },
  verdict: "READY",
  verdictKind: "READY",
  ...extra,
});

/** One sweep over `pulls`; `reports` and `merges` answer for land.mjs. */
function sweep(argv, pulls, { reports = {}, merges = {}, ...deps } = {}) {
  const lines = [];
  const asked = [];
  const exitCode = run(argv, {
    gh: () => ({ status: 0, stderr: "", stdout: JSON.stringify(pulls) }),
    hold: () => null,
    land: (args, { log }) => {
      asked.push(args);
      const number = Number(args[0]);
      if (args.includes("--merge")) {
        log(
          `report\n${merges[number] ?? "QUEUED: the PR is in the merge queue"}`
        );
        return 4;
      }
      const answer = reports[number] ?? report();
      if (answer instanceof Error) throw answer;
      log(JSON.stringify(answer));
      return 0;
    },
    log: (line) => lines.push(line),
    reviews: () => ({ comments: [], reviewers: BOTH }),
    ui: () => ({ status: "none" }),
    ...deps,
  });
  const merged = asked.filter((args) => args.includes("--merge"));
  return { asked, exitCode, lines, merged };
}

test("a ready PR enters the queue on the head that was read, only with --apply", () => {
  const dry = sweep([], [pull(7)]);
  assert.deepEqual(dry.merged, []);
  assert.ok(dry.lines[0].startsWith("#7 ready:"));
  const applied = sweep(["--apply"], [pull(7)]);
  assert.deepEqual(applied.merged, [
    ["7", "--head", HEAD, "--merge", "--no-wait"],
  ]);
  assert.ok(applied.lines[0].startsWith("#7 queued:"));
  assert.equal(applied.exitCode, 0);
});

test("drafts, forks and held PRs are not even asked about", () => {
  const { asked, lines } = sweep(
    ["--apply"],
    [
      pull(1, { isDraft: true }),
      pull(2, { isCrossRepository: true }),
      pull(3, { labels: [{ name: "hold" }] }),
      pull(4, { body: "Do not merge before 2027-01-05." }),
    ],
    { now: () => Date.parse("2026-12-27T00:00:00Z") }
  );
  assert.deepEqual(asked, []);
  assert.equal(lines.filter((line) => line.includes("waits")).length, 4);
});

test("what land.mjs or its gate refuses stays out", () => {
  const { merged, lines } = sweep(["--apply"], [pull(1), pull(2)], {
    reports: {
      1: report({
        verdict: "WAIT: 2 check(s) still running",
        verdictKind: "WAIT",
      }),
      2: report({ gate: { failures: ["fresh-review: none"], pass: false } }),
    },
  });
  assert.deepEqual(merged, []);
  assert.ok(lines[0].includes("still running"));
  assert.ok(lines[1].includes("gate: fresh-review: none"));
});

test("a person lands high risk, agent rules and unknown paths", () => {
  const high = { computed: "standard", label: "high" };
  const byPath = { computed: "high", label: "standard" };
  assert.ok(needsLead(report({ risk: high }), BOTH));
  assert.ok(needsLead(report({ risk: byPath }), BOTH));
  const rules = { known: true, owner: [], safety: ["AGENTS.md"] };
  assert.ok(needsLead(report({ paths: rules }), BOTH));
  const unknown = { known: false, owner: [], safety: [] };
  assert.ok(needsLead(report({ paths: unknown }), BOTH));
  assert.equal(needsLead(report(), BOTH), "");
});

test("both reviewers and the UI smoke are needed", () => {
  for (const only of BOTH) {
    const one = sweep(["--apply"], [pull(1)], {
      reviews: () => ({ comments: [], reviewers: [only] }),
    });
    assert.deepEqual(one.merged, []);
    assert.ok(one.lines[0].includes("no clean record"));
  }
  const ui = sweep(["--apply"], [pull(1)], {
    ui: () => ({ reason: "no UI smoke comment", status: "block" }),
  });
  assert.deepEqual(ui.merged, []);
});

test("PRs that already wait in the queue count, wherever they are in the list", () => {
  const inQueue = { merge: "QUEUED: the PR is in the merge queue", number: 9 };
  const { merged, lines } = sweep(
    ["--apply", "--max", "2"],
    [pull(9), pull(3), pull(2)],
    { reports: { 9: inQueue } }
  );
  assert.deepEqual(
    merged.map(([number]) => number),
    ["2"]
  );
  assert.ok(lines[1].includes("the queue is full"));
});

test("a PR that fails is reported and the next one still goes in", () => {
  const { merged, exitCode, lines } = sweep(
    ["--apply"],
    [pull(1), pull(2), pull(3)],
    {
      merges: { 2: "MERGE FAILED: HTTP 502" },
      reports: { 1: new Error("gh pr view failed") },
    }
  );
  assert.equal(merged.length, 2);
  assert.equal(exitCode, 1);
  assert.ok(lines[0].startsWith("#1 failed: gh pr view failed"));
  assert.ok(lines[1].startsWith("#2 failed: MERGE FAILED"));
  assert.ok(lines[2].startsWith("#3 queued:"));
});

test("an unknown queue state is not taken for a queued PR", () => {
  const { exitCode } = sweep(["--apply"], [pull(1)], {
    merges: { 1: "QUEUED-UNKNOWN: GitHub could not say" },
  });
  assert.equal(exitCode, 1);
});

test("the pause file stops everything, also when it is empty", () => {
  for (const reason of ["release day", ""]) {
    const { asked, exitCode, lines } = sweep(["--apply"], [pull(1)], {
      hold: () => reason,
    });
    assert.equal(exitCode, 3);
    assert.deepEqual(asked, []);
    assert.ok(lines[0].startsWith("PAUSED:"));
  }
});

test("arguments: only --apply and --max with a number", () => {
  assert.deepEqual(parseArgs(["--apply", "--max", "3"]), {
    apply: true,
    max: 3,
  });
  for (const bad of [["--merge"], ["--max"], ["--max", "0"], ["7"]])
    assert.throws(() => parseArgs(bad));
});
