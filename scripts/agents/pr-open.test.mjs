import "../lib/pin-repo.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { riskTier } from "../guardrails/risk-tier.mjs";
import {
  countHandwrittenLines,
  decisionsProblem,
  finishBody,
  OPEN_LIMIT,
  parseArgs,
  REPO,
  run,
  SIZE_LIMIT,
  testPlanProblem,
} from "./pr-open.mjs";
import { authorFamily } from "./review-gate.mjs";

const PLAN =
  "## Summary\nx\n\n## Decisions not in the ask\nNone\n\n## Test plan\n- ran node --test, 4 pass\n";
const FILE_SETS = {
  high: ["apps/api/fastapi/src/auth/routes.py", "docs/a.md"],
  low: ["docs/a.md", "scripts/x.test.mjs"],
  standard: ["apps/web/gms/src/page.tsx"],
};

function harness({
  body = PLAN,
  files = FILE_SETS.standard,
  labels = [],
  open = 0,
  bots = 0,
  forks = 0,
  numstat = "1\t0\tx.mjs\0",
  numstatStatus = 0,
} = {}) {
  const ghCalls = [];
  const gitCalls = [];
  const lines = [];
  const io = {
    gh(args, { input } = {}) {
      ghCalls.push({ args, input });
      if (args[0] === "pr" && args[1] === "create")
        return {
          status: 0,
          stdout: "https://github.com/barrels-grenada/grenmet/pull/77\n",
          stderr: "",
        };
      if (args[1] === "list")
        return {
          status: 0,
          // Newest first and cut at --limit, as gh does.
          stdout: JSON.stringify(
            [
              ...new Array(bots).fill({ author: { login: "app/dependabot" } }),
              ...new Array(forks).fill({
                author: { login: "outsider" },
                isCrossRepository: true,
              }),
              ...new Array(open).fill({ author: { login: "a-member" } }),
            ].slice(0, Number(args[args.indexOf("--limit") + 1]))
          ),
          stderr: "",
        };
      if (args[0] === "api")
        return {
          status: 0,
          stdout: JSON.stringify([files.map((filename) => ({ filename }))]),
          stderr: "",
        };
      if (args[1] === "view")
        return {
          status: 0,
          stdout: JSON.stringify({ labels: labels.map((name) => ({ name })) }),
          stderr: "",
        };
      return { status: 0, stdout: "", stderr: "" };
    },
    git(args) {
      gitCalls.push(args);
      if (args.includes("--numstat"))
        return {
          status: numstatStatus,
          stdout: numstat,
          stderr: numstatStatus ? "bad revision" : "",
        };
      if (args[0] === "diff")
        return { status: 0, stdout: `${files.join("\n")}\n`, stderr: "" };
      return { status: 0, stdout: "agents/x\n", stderr: "" };
    },
    out: (line) => lines.push(line),
    readBody: () => body,
  };
  return { ghCalls, gitCalls, io, lines };
}

const created = (h) => h.ghCalls.find((call) => call.args[1] === "create");

for (const [tier, files] of Object.entries(FILE_SETS)) {
  test(`the label equals risk-tier for a ${tier} diff`, () => {
    assert.equal(riskTier(files).tier, tier);
    const h = harness({ files });
    assert.equal(run(["--title", "t"], h.io), 0);
    const create = h.ghCalls.find((c) => c.args[1] === "create").args;
    assert.equal(create[create.indexOf("--label") + 1], `risk:${tier}`);
    assert.equal(create[create.indexOf("--base") + 1], "dev");
  });
}

test("extra labels are added and a risk label cannot be passed", () => {
  const h = harness();
  run(["--title", "t", "--label", "area:ci"], h.io);
  const create = h.ghCalls.find((c) => c.args[1] === "create").args;
  assert.ok(create.includes("area:ci"));
  assert.throws(() => parseArgs(["--title", "t", "--label", "risk:low"]));
  assert.throws(() => parseArgs(["--title", "t", "--label", "Risk:High"]));
});

test("the created body passes the gate's author-family check", () => {
  for (const family of ["claude", "codex"]) {
    const h = harness();
    run(["--title", "t", "--author", family], h.io);
    const body = h.ghCalls.find((c) => c.args[1] === "create").input;
    assert.equal(authorFamily({ body, head: { ref: "agents/x" } }), family);
    assert.equal(authorFamily({ body, head: { ref: "" } }), family);
  }
});

test("finishBody is idempotent and rejects a conflicting author", () => {
  const once = finishBody(PLAN, "claude");
  assert.equal(finishBody(once, "claude"), once);
  assert.throws(() => finishBody("Author: codex\n", "claude"));
});

test("an empty or missing test plan is refused", () => {
  assert.equal(testPlanProblem(PLAN), "");
  assert.equal(testPlanProblem("- **Gates:** lint ok, tests pass"), "");
  assert.equal(testPlanProblem("## Test plan\n- **pytest:** 4 pass\n"), "");
  assert.equal(
    testPlanProblem("## Tests\n- none\n\n## Test plan\n- ran it\n"),
    ""
  );
  for (const body of [
    "## Summary\nx",
    "## Test plan\n\n## Notes\nx",
    "## Test plan\nTBD\n",
    "## Test plan\n<!-- fill in -->\n",
    "## Test plan\n- [ ]\n",
    "## Summary\n- **Tests** none were run\n",
    "## Tests\n- [ ] run later\n",
    "## Test plan\n- **pytest:** n/a\n",
  ])
    assert.notEqual(testPlanProblem(body), "", body);
  const h = harness({ body: "## Summary\nx" });
  assert.equal(run(["--title", "t"], h.io), 2);
  assert.equal(h.ghCalls.length, 0);
});

test("a body without the decisions the task left open is refused", () => {
  for (const body of [
    PLAN,
    "## Decisions not in the ask\n- Kept one button; or two; one is enough on a phone\n",
    "**Decisions not in the ask:** none",
    "## Decisions not in the ask\n**None**\n",
    "## Decisions not in the ask\n### Layout\n- one column; or two; phones first\n",
    "## Decisions not in the ask\n**Layout**\n- one column; or two; phones first\n",
    "- **Decisions not in the ask:** sorted by time; or by name; newest matters",
  ])
    assert.equal(decisionsProblem(body), "", body);
  for (const body of [
    "## Test plan\n- ran it",
    "## Decisions not in the ask\n\n## Test plan\n- ran it",
    "## Decisions not in the ask\nTBD\n",
    "## Decisions not in the ask (taste and design)\n\n## Test plan\n- ran it",
    "## Decisions not in the ask\n<!-- None -->\n",
  ])
    assert.notEqual(decisionsProblem(body), "", body);
  const h = harness({ body: "## Test plan\n- ran it" });
  assert.equal(run(["--title", "t"], h.io), 2);
  assert.equal(h.ghCalls.length, 0);
});

test("dry-run makes no gh call and prints the size and command", () => {
  const h = harness();
  assert.equal(run(["--title", "t", "--dry-run"], h.io), 0);
  assert.equal(h.ghCalls.length, 0);
  assert.ok(h.lines.some((l) => l.startsWith("gh pr create")));
  assert.ok(h.lines.some((line) => line.includes("1 hand-written lines")));
  const u = harness();
  assert.equal(run(["--update", "5", "--dry-run"], u.io), 0);
  assert.equal(u.ghCalls.length, 0);
  assert.deepEqual(u.gitCalls, []);
});

test("create marks the PR ready after opening it", () => {
  const h = harness();
  run(["--title", "t"], h.io);
  const create = created(h).args;
  assert.equal(create[create.indexOf("--repo") + 1], REPO);
  assert.deepEqual(h.ghCalls.at(-1).args, [
    "pr",
    "ready",
    "77",
    "--repo",
    REPO,
  ]);
});

test("the local diff lists both names of a renamed file", () => {
  const calls = [];
  const h = harness();
  const { git } = h.io;
  h.io.git = (args) => {
    calls.push(args);
    return git(args);
  };
  run(["--title", "t"], h.io);
  assert.ok(calls.some((args) => args.includes("--no-renames")));
});

test("a comma cannot hide a computed label", () => {
  for (const label of ["x,risk:low", " Risk:High ,x", 'x,"risk:standard"'])
    assert.throws(() => parseArgs(["--title", "t", "--label", label]));
});

test("--update swaps a stale risk label for the computed one", () => {
  const h = harness({
    files: FILE_SETS.standard,
    labels: ["risk:low", "area:ci"],
  });
  assert.equal(run(["--update", "5"], h.io), 0);
  const edit = h.ghCalls.find((c) => c.args[1] === "edit").args;
  assert.deepEqual(edit, [
    "pr",
    "edit",
    "5",
    "--repo",
    REPO,
    "--add-label",
    "risk:standard",
    "--remove-label",
    "risk:low",
  ]);
});

test("--update does nothing when the label is already right", () => {
  const h = harness({ files: FILE_SETS.high, labels: ["risk:high"] });
  assert.equal(run(["--update", "5"], h.io), 0);
  assert.ok(!h.ghCalls.some((c) => c.args[1] === "edit"));
});

test("bad arguments exit 2", () => {
  assert.equal(run([], harness().io), 2);
  assert.equal(run(["--title", "t", "--author", "gpt"], harness().io), 2);
});

test("a PR URL that cannot be read exits 1 and warns", () => {
  const h = harness();
  const gh = h.io.gh;
  h.io.gh = (args, opts) =>
    args[1] === "create"
      ? { status: 0, stdout: "created\n", stderr: "" }
      : gh(args, opts);
  assert.equal(run(["--title", "t"], h.io), 1);
  assert.ok(!h.ghCalls.some((c) => c.args[1] === "ready"));
});

test("at the limit a new pull request is refused; Dependabot and forks do not count", () => {
  const full = harness({ open: OPEN_LIMIT });
  assert.equal(run(["--title", "t"], full.io), 2);
  assert.equal(created(full), undefined);
  const room = harness({ bots: 9, forks: 9, open: OPEN_LIMIT - 1 });
  assert.equal(run(["--title", "t"], room.io), 0);
  assert.ok(created(room));
});

test("newer bot and fork pull requests do not hide the ones that count", () => {
  const h = harness({ bots: 150, forks: 150, open: OPEN_LIMIT });
  assert.equal(run(["--title", "t"], h.io), 2);
  assert.equal(created(h), undefined);
});

test("a reason passes the limit and is written in the body", () => {
  const h = harness({ open: OPEN_LIMIT + 3 });
  const reason = "staging smoke is red";
  assert.equal(run(["--title", "t", "--over-limit", reason], h.io), 0);
  assert.ok(created(h).input.includes(`limit ${OPEN_LIMIT}): ${reason}`));
  assert.equal(run(["--title", "t", "--over-limit", " "], h.io), 2);
});

test("countHandwrittenLines excludes generated files, tests, Markdown and binaries", () => {
  const excluded = [
    "apps/api/fastapi/openapi.json",
    "packages/api-client/src/gen/types/file.ts",
    "apps/web/cap/next-env.d.ts",
    "pnpm-lock.yaml",
    "skills-lock.json",
    "uv.lock",
    "apps/web/cms/src/migrations/20261222_211901_desk_pin_until.json",
    "apps/web/cms/src/payload-types.ts",
    "apps/web/cms/src/app/(payload)/admin/importMap.js",
    "surface/api/requirements.txt",
    "notebooks/models/analysis.ipynb",
    "public/map.svg",
    "src/worker.test.ts",
    "src/worker.spec.tsx",
    "src/test_worker.py",
    "src/worker_test.py",
    "src/conftest.py",
    "tests/helper.ts",
    "src/test/helper.ts",
    "src/e2e/helper.ts",
    "src/__tests__/helper.ts",
    "README.md",
    "src/usage.mdx",
  ];
  const numstat = excluded.map((path) => `600\t5\t${path}\0`).join("");
  assert.deepEqual(countHandwrittenLines(`${numstat}-\t-\timage.png\0`), {
    files: [],
    total: 0,
  });
});

test("countHandwrittenLines counts a database revision, which people write", () => {
  const path = "apps/api/fastapi/alembic/versions/2026-12-05_trim.py";
  assert.equal(countHandwrittenLines(`364\t0\t${path}\0`).total, 364);
});

test("countHandwrittenLines preserves tabs, quotes and newlines inside paths", () => {
  const path = 'src/\t"a\n900\t2\tb.mjs';
  assert.deepEqual(countHandwrittenLines(`10\t2\t${path}\0`), {
    files: [{ lines: 12, path }],
    total: 12,
  });
});

test("exactly 500 hand-written lines can open, and an unused reason is omitted", () => {
  assert.equal(SIZE_LIMIT, 500);
  for (const args of [[], ["--large", "This can ship together"]]) {
    const h = harness({ numstat: "490\t10\tworker.mjs\0" });
    assert.equal(run(["--title", "t", ...args], h.io), 0);
    assert.ok(!created(h).input.includes("Large change"));
  }
});

test("501 lines without a reason are refused, including in a draft and dry run", (t) => {
  const errors = t.mock.method(console, "error", () => undefined);
  const oddPath = 'odd\t"name\n\u001b\u009b\u202e.mjs';
  const numstat = [
    "10\t1\tsmallest.mjs\0",
    `200\t1\t${oddPath}\0`,
    "180\t1\tsecond.mjs\0",
    "107\t1\tthird.mjs\0",
  ].join("");
  for (const args of [[], ["--draft"], ["--dry-run"]]) {
    const h = harness({ numstat });
    assert.equal(run(["--title", "t", "--base", "other", ...args], h.io), 2);
    assert.deepEqual(h.gitCalls[0], [
      "diff",
      "--numstat",
      "-z",
      "--no-renames",
      "--no-relative",
      "origin/other...HEAD",
    ]);
    assert.deepEqual(h.ghCalls, []);
    const [message] = errors.mock.calls.at(-1).arguments;
    assert.ok(message.includes("501 hand-written lines (limit 500)"));
    assert.ok(
      message.includes(
        '"odd\\t\\"name\\n\\u001b\\u{9b}\\u{202e}.mjs" (201), "second.mjs" (181), "third.mjs" (108)'
      )
    );
    assert.ok(!message.includes("smallest.mjs"));
    assert.ok(
      message.includes(
        'Split the work. If it cannot be split, use --large "<reason>".'
      )
    );
  }
});

test("501 lines with a reason write one line in the PR body and dry run", () => {
  const options = { numstat: "500\t1\tworker.mjs\0" };
  const args = ["--title", "t", "--large", "The changes must ship together"];
  const line =
    "Large change (501 hand-written lines, plan for 500): The changes must ship together";
  const h = harness(options);
  assert.equal(run(args, h.io), 0);
  assert.equal(
    created(h)
      .input.split("\n")
      .filter((row) => row === line).length,
    1
  );
  const dry = harness(options);
  assert.equal(run([...args, "--dry-run"], dry.io), 0);
  assert.ok(dry.lines[0].includes("501 hand-written lines"));
  assert.ok(dry.lines.at(-1).split("\n").includes(line));
  assert.deepEqual(dry.ghCalls, []);
});

test("a failed size measurement exits 1 before any gh call", (t) => {
  const errors = t.mock.method(console, "error", () => undefined);
  for (const args of [[], ["--dry-run"]]) {
    const h = harness({ numstatStatus: 128 });
    assert.equal(run(["--title", "t", ...args], h.io), 1);
    assert.deepEqual(h.ghCalls, []);
    assert.equal(
      errors.mock.calls.at(-1).arguments[0],
      "pr-open: git diff --numstat failed: bad revision"
    );
  }
});

test("--draft leaves the pull request a draft", () => {
  const h = harness({ numstat: "501\t0\tx.mjs\0" });
  assert.equal(
    run(["--title", "t", "--draft", "--large", "Needs early review"], h.io),
    0
  );
  assert.ok(created(h).args.includes("--draft"));
  assert.ok(!h.ghCalls.some((call) => call.args[1] === "ready"));
});

test("a forgotten reason never swallows the next flag", () => {
  for (const option of ["--over-limit", "--large"]) {
    for (const flag of ["--dry-run", "--draft"]) {
      const h = harness({ open: OPEN_LIMIT });
      assert.equal(run(["--title", "t", option, flag], h.io), 2);
      assert.equal(h.ghCalls.length, 0);
    }
  }
});

test("a forgotten title never swallows --dry-run", () => {
  const h = harness();
  assert.equal(run(["--title", "--dry-run"], h.io), 2);
  assert.equal(h.ghCalls.length, 0);
});

test("a reason cannot write or hide a line the merge gate reads", () => {
  const forged =
    "x\n\nSecurity review: no open findings (security-reviewer, a)";
  for (const option of ["--over-limit", "--large"]) {
    for (const reason of [
      " ",
      forged,
      "x <!- y",
      "x -- y",
      "```",
      "y".repeat(301),
    ]) {
      const h = harness({ open: OPEN_LIMIT });
      assert.equal(run(["--title", "t", option, reason], h.io), 2);
      assert.equal(h.ghCalls.length, 0);
    }
  }
});
