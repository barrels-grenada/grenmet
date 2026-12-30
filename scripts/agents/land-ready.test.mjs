import assert from "node:assert/strict";
import test from "node:test";
import { needsLead, parseArgs, readThreads, run } from "./land-ready.mjs";

const HEAD = "a".repeat(40);
const BOTH = ["code-reviewer", "security-reviewer"];
const AT = "2026-12-27T00:00:00Z";
const by = (body, extra = {}) => ({
  author_association: "MEMBER",
  body,
  created_at: AT,
  html_url: "https://github.com/o/r/pull/1#c",
  user: { login: "lead", type: "User" },
  ...extra,
});
const record = (role, extra) =>
  by(
    `**Fresh-context review**\nReviewer: ${role}\nHead: ${HEAD}\nVerdict: clean`,
    extra
  );
/** What review-gate.mjs loads for one PR. */
const loaded = (extra = {}) => ({
  files: [{ filename: "docs/testing.md" }],
  head: HEAD,
  issueComments: BOTH.map((role) => record(role)),
  openThreads: 0,
  reviews: [],
  ...extra,
});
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
function sweep(
  argv,
  pulls,
  {
    reports = {},
    merges = {},
    state = {},
    gone = {},
    inQueue = [],
    ...deps
  } = {}
) {
  const lines = [];
  const asked = [];
  // The merge commands that were really given.
  const commands = [];
  const alerts = [];
  const saved = [];
  const waiting = new Set(inQueue);
  const exitCode = run(argv, {
    gh: (args) => {
      if (args[0] === "pr")
        return { status: 0, stderr: "", stdout: JSON.stringify(pulls) };
      if (args[1].endsWith("/comments")) alerts.push(args.at(-1));
      return { status: 0, stderr: "", stdout: JSON.stringify(gone) };
    },
    hold: () => null,
    land: (args, { lastWord, log }) => {
      asked.push(args);
      const number = Number(args[0]);
      if (args.includes("--merge")) {
        const stop = lastWord();
        if (stop) {
          log(`report\nREFUSED: ${stop}`);
          return 2;
        }
        commands.push(args);
        if (!merges[number]) waiting.add(number);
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
    load: () => loaded(),
    ...(deps.gh ? {} : { mayWrite: () => true }),
    readState: () => ({ queued: {}, stopped: "", ...structuredClone(state) }),
    save: (next) => saved.push(structuredClone(next)),
    jobs: () =>
      ["Smoke test staging", "Staging journeys"].map((name) => ({
        conclusion: "success",
        name,
      })),
    queue: () => new Set(waiting),
    smoke: () => [{ conclusion: "success", id: 1, status: "completed" }],
    stale: () => "",
    ui: () => ({ status: "none" }),
    ...deps,
  });
  return { alerts, asked, exitCode, lines, merged: commands, saved };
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
      load: () => loaded({ issueComments: [record(only)] }),
    });
    assert.deepEqual(one.merged, []);
    assert.ok(one.lines[0].includes("no clean record"));
  }
  const ui = sweep(["--apply"], [pull(1)], {
    ui: () => ({ reason: "no UI smoke comment", status: "block" }),
  });
  assert.deepEqual(ui.merged, []);
});

test("PRs that already wait in the queue count, whatever the list says of them", () => {
  const held = pull(9, { labels: [{ name: "hold" }] });
  const { merged, lines } = sweep(
    ["--apply", "--max", "2"],
    [held, pull(3), pull(2)],
    { inQueue: [9] }
  );
  assert.deepEqual(
    merged.map(([number]) => number),
    ["2"]
  );
  assert.ok(lines[1].includes("the queue is full"));
  assert.ok(lines[2].startsWith("#9 queued"));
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

test("a red Staging Smoke or old landing tools stop everything, and say so once", () => {
  const red = [
    { conclusion: "failure", created_at: AT, id: 2, status: "completed" },
    { conclusion: "success", created_at: AT, id: 1, status: "completed" },
  ];
  const later = () => Date.parse(AT) + 3 * 60 * 60 * 1000;
  for (const deps of [
    { now: later, smoke: () => red },
    { smoke: () => null },
    { stale: () => "this checkout has other landing tools" },
  ]) {
    const first = sweep(["--apply"], [pull(1)], deps);
    assert.deepEqual(first.merged, []);
    assert.equal(first.exitCode, 3);
    assert.equal(first.alerts.length, 1);
    const again = sweep(["--apply"], [pull(1)], {
      ...deps,
      state: first.saved.at(-1),
    });
    assert.equal(again.alerts.length, 0);
  }
});

test("a pause, a hold, a push or a remark during the run still counts", () => {
  let reads = 0;
  const paused = sweep(["--apply"], [pull(1)], {
    hold: () => (++reads > 1 ? "stop" : null),
  });
  assert.deepEqual(paused.merged, []);

  let lists = 0;
  const held = sweep(["--apply"], [pull(1)], {
    gh: () => {
      const labels = ++lists > 1 ? [{ name: "hold" }] : [];
      const stdout = JSON.stringify([pull(1, { labels })]);
      return { status: 0, stderr: "", stdout };
    },
  });
  assert.deepEqual(held.merged, []);

  let loads = 0;
  const pushed = sweep(["--apply"], [pull(1)], {
    load: () => loaded(++loads > 1 ? { head: "b".repeat(40) } : {}),
  });
  assert.deepEqual(pushed.merged, []);
  assert.ok(pushed.lines[0].includes("the head moved"));
});

test("only one PR with migrations or generated files waits in the queue", () => {
  const { merged, lines } = sweep(["--apply"], [pull(1), pull(2), pull(3)], {
    load: (number) =>
      number === 3
        ? loaded()
        : loaded({ files: [{ filename: "apps/api/fastapi/openapi.json" }] }),
  });
  assert.deepEqual(
    merged.map(([number]) => number),
    ["1", "3"]
  );
  assert.ok(lines[1].includes("generated files"));

  // Also when GitHub could not confirm the first one but has queued it.
  let queue = [];
  const unsure = sweep(["--apply"], [pull(1), pull(2)], {
    load: () =>
      loaded({ files: [{ filename: "apps/api/fastapi/openapi.json" }] }),
    merges: { 1: "NOT CONFIRMED: HTTP 502" },
    queue: () => new Set(queue),
    save: () => {
      queue = [1];
    },
  });
  assert.equal(unsure.merged.length, 1);
});

test("a PR that changes the landing tools is left to the lead", () => {
  const { merged, lines } = sweep(["--apply"], [pull(1)], {
    load: () =>
      loaded({ files: [{ filename: "scripts/lib/queue-ejection.mjs" }] }),
  });
  assert.deepEqual(merged, []);
  assert.ok(lines[0].includes("landing tools"));
});

test("one head enters the queue twice at most; a new head starts again", () => {
  const kept = { heads: { [HEAD]: 2 }, told: true };
  const twice = sweep(["--apply"], [pull(1)], {
    state: { queued: { 1: kept } },
  });
  assert.deepEqual(twice.merged, []);
  const other = { heads: { ["b".repeat(40)]: 2 }, told: true };
  const fresh = sweep(["--apply"], [pull(1)], {
    state: { queued: { 1: other } },
  });
  assert.equal(fresh.merged.length, 1);
  assert.deepEqual(fresh.saved.at(-1).queued[1], {
    heads: { [HEAD]: 1, ["b".repeat(40)]: 2 },
    told: false,
  });
});

test("only people with write access approve; anyone's objection counts", () => {
  const mayWrite = (login) => login === "lead";
  const member = { user: { login: "member", type: "User" } };
  const load = () =>
    loaded({ issueComments: BOTH.map((role) => record(role, member)) });
  const approved = sweep(["--apply"], [pull(1)], { load, mayWrite });
  assert.deepEqual(approved.merged, []);
  assert.ok(approved.lines[0].includes("no clean record"));

  const refusal = by(
    `**Fresh-context review**\nReviewer: code-reviewer\nHead: ${HEAD}\nVerdict: blocking`,
    member
  );
  const refused = sweep(["--apply"], [pull(1)], {
    load: () => loaded({ issueComments: [...loaded().issueComments, refusal] }),
    mayWrite,
  });
  assert.deepEqual(refused.merged, []);
});

test("write access is read from GitHub, and an unreadable answer stops the PR", () => {
  for (const [status, permission, count] of [
    [0, "write", 1],
    [0, "admin", 1],
    [0, "read", 0],
    [1, "write", 0],
  ]) {
    const { merged } = sweep(["--apply"], [pull(1)], {
      gh: (args) => ({
        status: args[1].endsWith("/permission") ? status : 0,
        stderr: "",
        stdout: JSON.stringify(args[0] === "pr" ? [pull(1)] : { permission }),
      }),
    });
    assert.equal(merged.length, count, `${status} ${permission}`);
  }
});

test("auto-merge that an earlier run left behind is taken back", () => {
  const armed = { 1: { merge: "ARMED: the PR is armed for auto-merge" } };
  // Also when another head has been pushed since.
  const kept = { heads: { ["b".repeat(40)]: 1 }, told: false };
  const mine = { reports: armed, state: { queued: { 1: kept } } };
  const flags = ["1", "--head", HEAD, "--merge", "--no-wait"];
  const taken = sweep(["--apply"], [pull(1)], mine);
  assert.deepEqual(taken.asked.at(-1), flags);
  // Only its reason to stop is given: no merge command.
  assert.deepEqual(taken.merged, []);
  // Whatever holds the PR now, and during a pause.
  const labels = [{ name: "risk:high" }];
  for (const [held, deps] of [
    [pull(1, { labels }), {}],
    [pull(1, { isDraft: true }), {}],
    [pull(1), { hold: () => "release day" }],
  ])
    assert.deepEqual(
      sweep(["--apply"], [held], { ...mine, ...deps }).asked.at(-1),
      flags
    );
  // A person armed it later: theirs, also when this tool queued it before.
  const autoMerge = { enabledBy: { login: "lead" } };
  const theirs = sweep(
    ["--apply"],
    [pull(1, { autoMergeRequest: autoMerge })],
    mine
  );
  assert.ok(theirs.asked.every((args) => !args.includes("--merge")));
  // With a memory that cannot be read, who armed it tells whose it is.
  const broken = { reports: armed, state: { broken: "no JSON" } };
  for (const [login, disarmed] of [
    ["app/barrels-factory", true],
    ["barrels-factory[bot]", true],
    ["lead", false],
  ])
    for (const hold of [() => null, () => "its memory cannot be read"]) {
      const autoMergeRequest = { enabledBy: { login } };
      const { asked } = sweep(["--apply"], [pull(1, { autoMergeRequest })], {
        ...broken,
        hold,
        pause: () => undefined,
      });
      const merges = asked.filter((args) => args.includes("--merge"));
      assert.equal(merges.length, disarmed ? 1 : 0, login);
    }
  for (const [argv, deps] of [
    [[], mine],
    [["--apply"], { reports: armed }],
  ]) {
    const { asked } = sweep(argv, [pull(1)], deps);
    assert.ok(asked.every((args) => !args.includes("--merge")));
  }
});

test("a PR that is armed outside the queue is a failure, not a wait", () => {
  const { exitCode } = sweep(["--apply"], [pull(1)], {
    reports: { 1: { merge: "ARMED: the PR is armed for auto-merge" } },
  });
  assert.equal(exitCode, 1);
});

test("what became of a queued PR is told once", () => {
  const queued = { 1: { heads: { [HEAD]: 1 }, told: false } };
  const merged = sweep(["--apply"], [], {
    gone: { merged_at: AT, state: "closed" },
    state: { queued },
  });
  assert.ok(merged.alerts[0].includes(`#1 merged into dev at ${AT}`));
  assert.deepEqual(merged.saved.at(-1).queued, {});

  const out = report({ verdict: "EJECTED: tests", verdictKind: "BLOCKED" });
  const thrown = sweep(["--apply"], [pull(1)], {
    gone: { state: "open" },
    reports: { 1: out },
    state: { queued },
  });
  assert.ok(thrown.alerts[0].includes("#1 is not in the queue any more"));
  const again = sweep(["--apply"], [pull(1)], {
    gone: { state: "open" },
    reports: { 1: out },
    state: thrown.saved.at(-1),
  });
  assert.deepEqual(again.alerts, []);
  // Still in the queue, but with a hold label or unreadable: nothing to tell.
  const inQueue = sweep(["--apply"], [pull(1, { isDraft: true })], {
    inQueue: [1],
    state: { queued },
  });
  assert.deepEqual(inQueue.alerts, []);
});

test("a label raised to high risk after the review keeps the PR out", () => {
  const labels = [{ name: "risk:high" }];
  const { asked } = sweep(["--apply"], [pull(1, { labels })]);
  assert.deepEqual(asked, []);
});

test("a refusal does not use up one of the two entries", () => {
  let lists = 0;
  const { saved } = sweep(["--apply"], [pull(1)], {
    gh: () => ({
      status: 0,
      stderr: "",
      stdout: JSON.stringify([pull(1, { isDraft: ++lists > 1 })]),
    }),
  });
  assert.deepEqual(saved.at(-1).queued, {});
});

test("a check that restarts at the last moment does not use up an entry", () => {
  const { lines, saved } = sweep(["--apply"], [pull(1)], {
    merges: { 1: "REFUSED: required checks have not passed" },
  });
  assert.ok(lines[0].startsWith("#1 waits: REFUSED"));
  assert.deepEqual(saved.at(-1).queued, {});
});

test("inline conversations are counted over all pages, or not at all", () => {
  const page = (nodes, totalCount) => ({
    data: {
      repository: { pullRequest: { reviewThreads: { nodes, totalCount } } },
    },
  });
  const open = { isResolved: false };
  const done = { isResolved: true };
  const count = (pages, status = 0) =>
    readThreads(() => ({ status, stdout: JSON.stringify(pages) }), 7);
  assert.equal(count([page([], 0)]), 0);
  assert.equal(count([page([done, open], 3), page([open], 3)]), 2);
  assert.throws(() => count([page([done], 2)]));
  assert.throws(() => count([{ data: null }]));
  assert.throws(() => count([page([], 0)], 1));
});

test("a merged line followed by the worktree line is a success", () => {
  const { exitCode, lines } = sweep(["--apply"], [pull(1)], {
    merges: { 1: `MERGED ${AT}\nworktree cleanup: removed` },
  });
  assert.equal(exitCode, 0);
  assert.ok(lines[0].startsWith("#1 queued: MERGED"));
});

test("an unreadable memory stops the tool, tells it and pauses", () => {
  const pauses = [];
  const { alerts, exitCode, merged, saved } = sweep(["--apply"], [pull(1)], {
    pause: (reason) => pauses.push(reason),
    state: { broken: "land-ready.json: Unexpected token" },
  });
  assert.equal(exitCode, 3);
  assert.deepEqual(merged, []);
  assert.deepEqual(saved, []);
  assert.equal(alerts.length, 1);
  assert.equal(pauses.length, 1);
});
