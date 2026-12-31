import "../lib/pin-repo.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildPlan } from "../ci/ui-smoke/plan.mjs";
import { GRENMET_REPO } from "../lib/repo.mjs";
import {
  ciRound,
  cleanWorktree,
  EXIT,
  failedHeads,
  failureLines,
  hasBrowserCheck,
  loadDevPlan,
  parseArgs,
  readRoles,
  reviewRounds,
  run,
  uiCheck,
  waitForCi,
  waitForDev,
} from "./land-flow.mjs";
import { formatRecord, parseRecords } from "./run-record.mjs";

const NEEDS_NUMBER = /number is needed/u;
const TAKES_REASON = /takes a reason/u;
const CANNOT_READ = /cannot read/u;
const POSITIVE = /positive/u;
const REPO_RULE = /owner\/name/u;
const UNEXPECTED = /unexpected/u;
const NEEDS_HEAD = /--head <full reviewed sha> is needed/u;
const FULL_HEAD = /full 40-character/u;
const SUMMARY =
  /^LAND-SUMMARY pr=7 head=a{40} ci_rounds=0 review_rounds=0 wall=\d+s outcome=merged$/u;
const MAIN_CHECKOUT = /main checkout/u;
const NOT_EMPTY = /not empty/u;
const REPO = GRENMET_REPO;
const HEAD = "a".repeat(40);
const H1 = "1".repeat(40);
const H2 = "2".repeat(40);
const MERGE_SHA = "c".repeat(40);
const RUN_LINK = `https://github.com/${REPO}/actions/runs/555/job/9`;
const ORDINARY = "apps/web/gms/src/app/page.tsx";

const ME = "land-bot";
const TRUST = { commits: new Set([H1, H2, HEAD]), login: ME };
const marker = (head, login = ME) => ({
  user: { login },
  body: `CI failed.\n<!-- land-flow:ci-failed head=${head} -->`,
});
const ok = (value) => ({
  status: 0,
  stderr: "",
  stdout: typeof value === "string" ? value : JSON.stringify(value),
});
const check = (name, bucket) => ({
  bucket,
  link: RUN_LINK,
  name,
  state: bucket.toUpperCase(),
  workflow: "CI",
});
const GREEN = [check("CI Success", "pass"), check("Build Web Apps", "pass")];
const RED = [check("CI Success", "fail"), check("Build Web Apps", "pass")];
const PENDING = [check("CI Success", "pending")];
const LOG =
  "API tests\tRun pytest\t2026-12-05T10:00:00.1Z tests/a.py::test_x FAILED\n" +
  "API tests\tRun pytest\t2026-12-05T10:00:01.1Z collecting ...\n" +
  "API tests\tRun pytest\t2026-12-05T10:00:02.1Z E   AssertionError: 1 != 2\n";

function pull(overrides = {}) {
  return {
    baseRefName: "dev",
    body: "Summary",
    changedFiles: 1,
    headRefOid: HEAD,
    isDraft: false,
    labels: [{ name: "risk:standard" }],
    mergeStateStatus: "CLEAN",
    number: 7,
    state: "OPEN",
    title: "t",
    ...overrides,
  };
}

function fakeGh({
  pr = pull(),
  checks = [GREEN],
  issueComments = [],
  alerts = [],
  devRuns = [
    [{ conclusion: "success", databaseId: 1, name: "CI", status: "completed" }],
  ],
  inline = [],
  commits = [HEAD, H1, H2],
  commentFails = false,
  laterCommits = null,
  userFails = false,
  secondHead,
  files = ["docs/note.md"],
  runHead = HEAD,
  runOverrides = {},
  jobOverrides = {},
} = {}) {
  const calls = [];
  const posts = [];
  const counters = { checks: 0, dev: 0 };
  const gh = (args, extra = {}) => {
    calls.push(args);
    if (args.includes("--method")) {
      posts.push({ args, body: JSON.parse(extra.input ?? "{}").body });
      return ok("");
    }
    const [group, action] = args;
    if (group === "pr" && action === "view") {
      if (args.includes("mergeCommit"))
        return ok({ mergeCommit: { oid: MERGE_SHA } });
      counters.views = (counters.views ?? 0) + 1;
      return ok(
        counters.views >= 2 && secondHead
          ? { ...pr, headRefOid: secondHead }
          : pr
      );
    }
    if (group === "pr" && action === "checks") {
      const list = checks[Math.min(counters.checks++, checks.length - 1)];
      return ok(list);
    }
    if (group === "pr" && action === "comment")
      return commentFails ? { status: 1, stderr: "403", stdout: "" } : ok("");
    if (group === "api" && action === "user")
      return userFails
        ? { status: 1, stderr: "x", stdout: "" }
        : ok({ login: ME });
    // land.mjs reads CODEOWNERS at the base branch's tip.
    if (group === "api" && action === `repos/${REPO}/branches/dev`)
      return ok({ commit: { sha: MERGE_SHA } });
    if (group === "api" && action.includes("/contents/.github/CODEOWNERS?"))
      return ok({
        content: Buffer.from("/.github/ @team").toString("base64"),
      });
    if (group === "api" && action.includes("/commits"))
      return ok([commits.map((sha) => ({ sha }))]);
    if (group === "run" && action === "view") return ok(LOG);
    if (group === "api" && action.includes("/compare/"))
      return laterCommits === null
        ? { status: 1, stderr: "404", stdout: "" }
        : ok({ commits: laterCommits.map((sha) => ({ sha })) });
    if (group === "run" && action === "list") {
      if (laterCommits && !args.includes(laterCommits.at(-1))) return ok([]);
      return ok(devRuns[Math.min(counters.dev++, devRuns.length - 1)]);
    }
    if (group === "api" && action.includes("/issues/"))
      return ok([issueComments]);
    if (
      group === "api" &&
      action.includes("/pulls/") &&
      action.includes("/comments")
    )
      return ok([inline]);
    if (group === "api" && action.includes("code-scanning"))
      return alerts === null
        ? { status: 1, stderr: "403", stdout: "" }
        : ok(alerts);
    if (group === "api" && action.includes("/files"))
      return ok([files.map((filename) => ({ filename, status: "modified" }))]);
    if (group === "api" && action.endsWith("/jobs"))
      return ok({
        jobs: [
          {
            conclusion: "success",
            name: "Browser journeys",
            steps: [{ conclusion: "success", name: "UI smoke - run" }],
            ...jobOverrides,
          },
        ],
      });
    if (group === "api" && action.includes("/actions/runs/"))
      return runHead === null
        ? { status: 1, stderr: "404", stdout: "" }
        : ok({
            conclusion: "success",
            head_repository: { full_name: REPO },
            head_sha: runHead,
            path: ".github/workflows/e2e.yml",
            repository: { full_name: REPO },
            updated_at: "2026-12-06T10:00:00Z",
            ...runOverrides,
          });
    if (group === "api" && args.includes(".changed_files"))
      return ok(String(files.length));
    return { status: 1, stderr: `unexpected gh ${args.join(" ")}`, stdout: "" };
  };
  return { calls, gh, posts };
}

function harness(overrides = {}, { land, cleaner } = {}) {
  const fake = fakeGh(overrides);
  const out = [];
  let clock = 0;
  const landCalls = [];
  // A merge needs the reviewed head; a test that is about its absence calls run.
  const code = (argv) =>
    run(argv.includes("--head") ? argv : [...argv, "--head", HEAD], {
      clean: cleaner ?? (() => ({ removed: ["node_modules"], why: "" })),
      gh: fake.gh,
      planOf: () => buildPlan,
      land:
        land ??
        ((args, deps) => {
          landCalls.push(args);
          deps.log(
            "Verdict\nGate: PASS (review-gate exit 0)\nMERGED 2026-12-05T18:00:00Z"
          );
          return EXIT.READY;
        }),
      log: (text) => out.push(text),
      now: () => clock,
      wait: (ms) => {
        clock += ms;
      },
    });
  return { ...fake, code, landCalls, out };
}

const has = (out, text) => out.some((line) => line.includes(text));
const merges = (calls) =>
  calls.filter((c) => c[0] === "pr" && c[1] === "merge");

test("parseArgs reads the flags and rejects bad input", () => {
  const options = parseArgs([
    "7",
    "--dry-run",
    "--no-clean",
    "--wait-minutes",
    "3",
  ]);
  assert.equal(options.number, 7);
  assert.equal(options.dryRun, true);
  assert.equal(options.clean, false);
  assert.equal(options.waitMinutes, 3);
  assert.throws(() => parseArgs([]), NEEDS_NUMBER);
  assert.throws(() => parseArgs(["7", "--wait-minutes", "0"]), POSITIVE);
  assert.throws(() => parseArgs(["7", "--repo", "bad"]), REPO_RULE);
  assert.throws(() => parseArgs(["7", "x"]), UNEXPECTED);
});

test("waitForCi polls in bounded foreground steps then passes", () => {
  const { gh } = fakeGh({ checks: [PENDING, PENDING, GREEN] });
  let clock = 0;
  const waits = [];
  const result = waitForCi(
    gh,
    { number: 7, pollSeconds: 30, repo: REPO, waitMinutes: 5 },
    {
      now: () => clock,
      wait: (ms) => {
        waits.push(ms);
        clock += ms;
      },
    }
  );
  assert.equal(result.outcome, "pass");
  assert.deepEqual(waits, [30_000, 30_000]);
});

test("waitForCi gives up at the deadline", () => {
  const { gh } = fakeGh({ checks: [PENDING] });
  let clock = 0;
  const result = waitForCi(
    gh,
    { number: 7, pollSeconds: 60, repo: REPO, waitMinutes: 2 },
    {
      now: () => clock,
      wait: (ms) => {
        clock += ms;
      },
    }
  );
  assert.equal(result.state, "timeout");
  assert.deepEqual(result.summary.pending, ["CI Success"]);
});

test("failureLines keeps the job and only failing lines, no timestamps", () => {
  const jobs = failureLines(LOG);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].job, "API tests");
  assert.deepEqual(jobs[0].lines, [
    "tests/a.py::test_x FAILED",
    "E   AssertionError: 1 != 2",
  ]);
});

test("ciRound counts distinct failed heads and stops on the third", () => {
  assert.deepEqual(ciRound([], H1, TRUST), {
    recorded: false,
    round: 1,
    stop: false,
  });
  assert.equal(ciRound([marker(H1)], H1, TRUST).round, 1);
  assert.equal(ciRound([marker(H1)], H2, TRUST).round, 2);
  const third = ciRound([marker(H1), marker(H2)], HEAD, TRUST);
  assert.equal(third.round, 3);
  assert.equal(third.stop, true);
  assert.equal(failedHeads([marker(H1), marker(H1)]).size, 1);
});

test("reviewRounds counts heads with a full review record", () => {
  const record = (head) => ({
    body: `Reviewer: x\nHead: ${head}\nVerdict: clean`,
  });
  assert.equal(
    reviewRounds([record(H1), record(H1), record(H2), { body: "hi" }]),
    2
  );
});

test("a failing head prints job and lines, records the round, exits 6", () => {
  const h = harness({ checks: [RED] });
  assert.equal(h.code(["7"]), EXIT.CI_FAILED);
  assert.ok(has(h.out, "[ci] job API tests"));
  assert.ok(has(h.out, "AssertionError: 1 != 2"));
  assert.ok(has(h.out, "repair round 1 of 2"));
  const posted = h.calls.find((c) => c[0] === "pr" && c[1] === "comment");
  assert.ok(posted?.at(-1).includes(`head=${HEAD}`));
  assert.equal(merges(h.calls).length, 0);
  assert.ok(h.out.at(-1).includes("ci_rounds=1"));
});

test("the third failed head says stop and report and posts nothing", () => {
  const h = harness({ checks: [RED], issueComments: [marker(H1), marker(H2)] });
  assert.equal(h.code(["7"]), EXIT.STOP);
  assert.ok(has(h.out, "stop and report"));
  assert.equal(
    h.calls.some((c) => c[0] === "pr" && c[1] === "comment"),
    false
  );
  assert.ok(h.out.at(-1).includes("ci_rounds=3"));
});

test("dry run on a failing head does not post the marker", () => {
  const h = harness({ checks: [RED] });
  assert.equal(h.code(["7", "--dry-run"]), EXIT.CI_FAILED);
  assert.equal(
    h.calls.some((c) => c[0] === "pr" && c[1] === "comment"),
    false
  );
});

test("a draft PR stops at the gates step with BLOCKED", () => {
  const h = harness({ pr: pull({ isDraft: true }) });
  assert.equal(h.code(["7"]), EXIT.BLOCKED);
  assert.ok(has(h.out, "draft=yes"));
  assert.equal(h.landCalls.length, 0);
});

test("a PR with the wrong base stops", () => {
  const h = harness({ pr: pull({ baseRefName: "main" }) });
  assert.equal(h.code(["7"]), EXIT.BLOCKED);
  assert.ok(has(h.out, "base=main"));
  assert.equal(h.landCalls.length, 0);
});

test("a risk:high PR without a review line is blocked", () => {
  const h = harness({ pr: pull({ labels: [{ name: "risk:high" }] }) });
  assert.equal(h.code(["7"]), EXIT.BLOCKED);
  assert.ok(has(h.out, "line missing or stale"));
});

test("bot comments and CodeQL alerts for the head are listed", () => {
  const h = harness({
    alerts: [
      {
        most_recent_instance: {
          commit_sha: HEAD,
          location: { path: "a.js", start_line: 3 },
        },
        rule: { id: "js/xss", severity: "error" },
      },
      { most_recent_instance: { commit_sha: H1 }, rule: { id: "old" } },
    ],
    inline: [
      {
        body: "_Potential issue_ | _Major_",
        original_commit_id: HEAD,
        path: ORDINARY,
        line: 12,
        user: { login: "review-bot[bot]" },
      },
    ],
  });
  h.code(["7", "--dry-run"]);
  assert.ok(has(h.out, "1 inline comment(s) on the head"));
  assert.ok(has(h.out, "1 open CodeQL alert(s)"));
  assert.ok(has(h.out, "CodeQL js/xss a.js:3"));
  assert.ok(has(h.out, "review-bot[bot]"));
});

test("unreadable code scanning is reported, not fatal", () => {
  const h = harness({ alerts: null });
  h.code(["7", "--dry-run"]);
  assert.ok(has(h.out, "CodeQL alerts unavailable"));
});

test("dry run asks land for the gate only and merges nothing", () => {
  const h = harness();
  assert.equal(h.code(["7", "--dry-run"]), EXIT.READY);
  assert.ok(h.landCalls[0].includes("--gate"));
  assert.ok(has(h.out, `--match-head-commit ${HEAD}`));
  assert.ok(h.out.at(-1).endsWith("outcome=would-merge dry-run"));
  assert.equal(merges(h.calls).length, 0);
});

test("without the reviewed head a run stops before it reads or changes anything", () => {
  const { calls, gh } = fakeGh();
  let landed = false;
  const land = () => {
    landed = true;
    return EXIT.READY;
  };
  assert.throws(
    () => run(["7"], { gh, land, log: () => undefined }),
    NEEDS_HEAD
  );
  assert.throws(() => parseArgs(["7", "--head", "abc1234"]), FULL_HEAD);
  assert.equal(parseArgs(["7", "--head", HEAD.toUpperCase()]).head, HEAD);
  assert.equal(calls.length, 0);
  assert.equal(landed, false);
});

test("the reviewed head is passed on to land", () => {
  const h = harness();
  h.code(["7", "--head", HEAD]);
  const args = h.landCalls[0];
  assert.ok(args.includes("--merge"));
  assert.equal(args[args.indexOf("--head") + 1], HEAD);
});

test("when the PR has another head than the reviewed one nothing is posted", () => {
  const cases = [
    [{ checks: [RED] }, []],
    [{ files: [ORDINARY] }, ["--no-ui-check", "looked at it"]],
    [{ checks: [PENDING] }, []],
  ];
  for (const [state, flags] of cases) {
    const h = harness(state);
    assert.equal(h.code(["7", "--head", H1, ...flags]), EXIT.BLOCKED);
    assert.ok(has(h.out, `the PR head is ${HEAD}, not the reviewed ${H1}`));
    assert.deepEqual(h.posts, []);
    assert.equal(
      h.calls.some((call) => call[0] === "pr" && call[1] === "comment"),
      false
    );
    assert.equal(h.landCalls.length, 0);
  }
});

test("a head that changes just before a comment is posted stops the comment", () => {
  for (const [state, flags] of [
    [{ checks: [RED] }, []],
    [{ files: [ORDINARY] }, ["--no-ui-check", "looked at it"]],
  ]) {
    const h = harness({ ...state, secondHead: H1 });
    assert.equal(h.code(["7", ...flags]), EXIT.BLOCKED);
    assert.ok(has(h.out, `the PR head is ${H1}, not the reviewed ${HEAD}`));
    assert.equal(
      h.calls.some((call) => call[0] === "pr" && call[1] === "comment"),
      false
    );
    assert.equal(h.landCalls.length, 0);
  }
});

test("a full run merges through land, checks dev, cleans and summarises", () => {
  const cleaned = [];
  const h = harness(
    {},
    {
      cleaner: (path) => {
        cleaned.push(path);
        return { removed: [".next"], why: "" };
      },
    }
  );
  assert.equal(h.code(["7", "--worktree", "/tmp/wt"]), EXIT.READY);
  assert.ok(h.landCalls[0].includes("--merge"));
  assert.ok(has(h.out, "[merge] MERGED 2026-12-05T18:00:00Z"));
  assert.ok(has(h.out, `[dev] clean on ${MERGE_SHA.slice(0, 12)}`));
  assert.deepEqual(cleaned, ["/tmp/wt"]);
  assert.match(h.out.at(-1), SUMMARY);
});

test("a refused merge from land is passed on and nothing is cleaned", () => {
  let cleaned = false;
  const h = harness(
    {},
    {
      cleaner: () => {
        cleaned = true;
        return { removed: [], why: "" };
      },
      land: (_a, deps) => {
        deps.log("Gate: FAIL\nREFUSED: the review gate did not pass");
        return EXIT.BLOCKED;
      },
    }
  );
  assert.equal(h.code(["7"]), EXIT.BLOCKED);
  assert.equal(cleaned, false);
  assert.ok(has(h.out, "[merge] REFUSED"));
});

test("a failed dev run prints the failing job and does not clean", () => {
  let cleaned = false;
  const h = harness(
    {
      devRuns: [
        [
          {
            conclusion: "failure",
            databaseId: 555,
            name: "CI",
            status: "completed",
          },
        ],
      ],
    },
    {
      cleaner: () => {
        cleaned = true;
        return { removed: [], why: "" };
      },
    }
  );
  assert.equal(h.code(["7"]), EXIT.DEV_FAILED);
  assert.ok(has(h.out, "[dev] FAIL"));
  assert.ok(has(h.out, "AssertionError"));
  assert.equal(cleaned, false);
});

test("waitForDev waits for completion", () => {
  const { gh } = fakeGh({
    devRuns: [
      [{ conclusion: null, databaseId: 1, name: "CI", status: "in_progress" }],
      [
        {
          conclusion: "success",
          databaseId: 1,
          name: "CI",
          status: "completed",
        },
      ],
    ],
  });
  let clock = 0;
  const result = waitForDev(
    gh,
    { pollSeconds: 10, repo: REPO, waitMinutes: 5 },
    MERGE_SHA,
    {
      now: () => clock,
      wait: (ms) => {
        clock += ms;
      },
    }
  );
  assert.equal(result.state, "pass");
});

test("waitForDev uses the first later dev commit when a queued PR has no run of its own", () => {
  const later = "c".repeat(40);
  const { gh, calls } = fakeGh({ laterCommits: [later] });
  const result = waitForDev(
    gh,
    { pollSeconds: 10, repo: REPO, waitMinutes: 5 },
    MERGE_SHA,
    { now: () => 0, wait: () => undefined }
  );
  assert.equal(result.state, "pass");
  assert.ok(calls.some((args) => args.includes(later)));
});

test("cleanWorktree removes only in a linked, clean worktree", () => {
  const removed = [];
  const make =
    ({ gitDir, common, status }) =>
    (args) => {
      if (args.includes("--absolute-git-dir"))
        return { status: 0, stdout: `${gitDir}\n` };
      if (args.includes("--git-common-dir"))
        return { status: 0, stdout: `${common}\n` };
      return { status: 0, stdout: status };
    };
  const exists = (path) =>
    path.endsWith("node_modules") || path.endsWith(".next");
  const list = (path) => (path === "/w/apps/web" ? ["gms"] : []);
  const remove = (path) => removed.push(path);
  const main = cleanWorktree("/w", {
    exists,
    kind: () => "directory",
    list,
    git: make({ common: "/m/.git", gitDir: "/m/.git", status: "" }),
    remove,
  });
  assert.match(main.why, MAIN_CHECKOUT);
  const dirty = cleanWorktree("/w", {
    exists,
    kind: () => "directory",
    list,
    git: make({
      common: "/m/.git",
      gitDir: "/m/.git/worktrees/w",
      status: " M a\n",
    }),
    remove,
  });
  assert.match(dirty.why, NOT_EMPTY);
  assert.equal(removed.length, 0);
  const clean = cleanWorktree("/w", {
    exists,
    kind: () => "directory",
    list,
    git: make({ common: "/m/.git", gitDir: "/m/.git/worktrees/w", status: "" }),
    remove,
  });
  assert.deepEqual(clean.removed, [
    "node_modules",
    ".next",
    "apps/web/gms/node_modules",
    "apps/web/gms/.next",
  ]);
  assert.equal(removed.length, 4);
});

test("only markers by this account for PR commits count", () => {
  const forged = marker(H1, "someone-else");
  const foreign = marker("9".repeat(40));
  assert.equal(failedHeads([forged, foreign, marker(H2)], TRUST).size, 1);
  assert.equal(ciRound([forged, marker(H2)], HEAD, TRUST).round, 2);
});

test("a failed record comment stops the flow", () => {
  const h = harness({ checks: [RED], commentFails: true });
  assert.equal(h.code(["7"]), EXIT.STOP);
  assert.ok(has(h.out, "could not record the repair round"));
});

test("an unreadable account stops instead of miscounting", () => {
  const h = harness({ checks: [RED], userFails: true });
  assert.equal(h.code(["7"]), EXIT.STOP);
  assert.ok(has(h.out, "cannot count repair rounds"));
});

test("a head that changed during the run blocks", () => {
  const h = harness({ secondHead: H1 });
  assert.equal(h.code(["7"]), EXIT.BLOCKED);
  assert.ok(has(h.out, "[gates] head changed"));
  assert.equal(h.landCalls.length, 0);
});

test("an unreadable PR waits, it is not a usage error", () => {
  const out = [];
  const code = run(["7", "--head", HEAD], {
    gh: () => ({ status: 1, stderr: "x", stdout: "" }),
    log: (text) => out.push(text),
    now: () => 0,
    wait: () => undefined,
  });
  assert.equal(code, EXIT.WAIT);
});

test("untrusted text is announced as data", () => {
  const h = harness({ checks: [RED] });
  h.code(["7"]);
  assert.ok(has(h.out, "data from the PR"));
});

test("cleanWorktree skips symbolic links and plain files", () => {
  const removed = [];
  const result = cleanWorktree("/w", {
    exists: () => true,
    git: (args) => {
      if (args.includes("--absolute-git-dir"))
        return { status: 0, stdout: "/m/.git/worktrees/w\n" };
      if (args.includes("--git-common-dir"))
        return { status: 0, stdout: "/m/.git\n" };
      return { status: 0, stdout: "" };
    },
    kind: (path) => {
      const kinds = { "/w/node_modules": "symlink", "/w/out": "directory" };
      return kinds[path] ?? "other";
    },
    list: () => [],
    remove: (path) => removed.push(path),
  });
  assert.deepEqual(removed, ["/w/out"]);
  assert.deepEqual(result.removed, ["out"]);
});

const SMOKE_RUN = `https://github.com/${REPO}/actions/runs/777`;
const smoke = ({
  verdict = "passed",
  lines = "- **gms**: `/` (4 loads, 0 failing)",
  extra = "",
  updated = "2026-12-06T09:00:00Z",
} = {}) => ({
  body: `<!-- ui-smoke -->\n### UI smoke: ${verdict}\n\n${lines}\n${extra}\n\nScreenshots: artifact \`ui-smoke\` on [the run](${SMOKE_RUN}).`,
  updated_at: updated,
  user: { login: "github-actions[bot]" },
});
const UI_FILES = ["apps/web/gms/src/app/page.tsx"];
const posted = (calls) =>
  calls.filter((c) => c[0] === "pr" && c[1] === "comment");

test("ui gate: no UI files means no browser check", () => {
  const h = harness();
  assert.equal(h.code(["7"]), EXIT.READY);
  assert.ok(has(h.out, "[ui] no UI files changed"));
});

test("ui gate: a passing smoke on the head lets a UI change merge", () => {
  const h = harness({ files: UI_FILES, issueComments: [smoke()] });
  assert.equal(h.code(["7"]), EXIT.READY);
  assert.ok(has(h.out, "UI smoke passed on this head"));
  assert.equal(h.landCalls.length, 1);
});

test("ui gate: missing, failed, unlisted app, bad bot, old head, bad run block", () => {
  const cases = [
    [{ issueComments: [] }, "no UI smoke comment"],
    [{ issueComments: [smoke({ verdict: "failed" })] }, 'verdict is "failed"'],
    [
      {
        issueComments: [
          smoke({ lines: "- **cap**: `/` (4 loads, 0 failing)" }),
        ],
      },
      "does not list gms",
    ],
    [
      {
        issueComments: [
          smoke({ lines: "- **gms**: `/` (4 loads, 1 failing)" }),
        ],
      },
      "does not list gms",
    ],
    [
      { issueComments: [{ ...smoke(), user: { login: "someone" } }] },
      "no UI smoke comment",
    ],
    [{ issueComments: [smoke()], runHead: "9".repeat(40) }, "older head"],
    [
      { issueComments: [smoke()], runOverrides: { conclusion: "failure" } },
      "concluded failure",
    ],
    [
      {
        issueComments: [smoke()],
        runOverrides: { path: ".github/workflows/evil.yml" },
      },
      "not the e2e workflow",
    ],
    [
      {
        issueComments: [smoke()],
        runOverrides: { head_repository: { full_name: "x/fork" } },
      },
      "another repository",
    ],
    [
      { issueComments: [smoke({ updated: "2026-12-06T11:00:00Z" })] },
      "edited after the run",
    ],
    [
      {
        issueComments: [smoke()],
        jobOverrides: {
          steps: [{ conclusion: "skipped", name: "UI smoke - run" }],
        },
      },
      "did not succeed",
    ],
  ];
  for (const [overrides, reason] of cases) {
    const h = harness({ files: UI_FILES, ...overrides });
    assert.equal(h.code(["7"]), EXIT.BLOCKED, reason);
    assert.ok(has(h.out, reason), reason);
    assert.equal(h.landCalls.length, 0);
    assert.ok(has(h.out, "outcome=ui-check-missing"));
  }
});

test("ui gate: uncovered apps and packages/ui do not block, they are recorded", () => {
  for (const [file, name] of [
    ["packages/ui/src/a.tsx", "packages/ui"],
    ["apps/pwa/printix/src/a.ts", "printix"],
    ["apps/web/account/src/app/page.tsx", "account"],
  ]) {
    const h = harness({ files: [file] });
    assert.equal(h.code(["7"]), EXIT.READY);
    assert.ok(has(h.out, `[ui] not covered: ${name}`));
    assert.ok(has(h.out, `ui_check="not-covered:${name}"`));
    assert.equal(h.landCalls.length, 1);
  }
});

test("ui gate: gms plus account passes on gms and records account as uncovered", () => {
  const h = harness({
    files: [...UI_FILES, "apps/web/account/src/app/page.tsx"],
    issueComments: [smoke()],
  });
  assert.equal(h.code(["7"]), EXIT.READY);
  assert.ok(has(h.out, 'ui_check="not-covered:account"'));
});

test("ui gate: uncovered apps named by the comment are recorded too", () => {
  const h = harness({
    files: UI_FILES,
    issueComments: [
      smoke({
        extra: "Not covered (no Playwright setup, so NOT checked): `hr`",
      }),
    ],
  });
  assert.equal(h.code(["7"]), EXIT.READY);
  assert.ok(has(h.out, 'ui_check="not-covered:hr"'));
});

test("ui gate: not-rendered routes of a covered app are recorded, not blocked", () => {
  const h = harness({
    files: UI_FILES,
    issueComments: [
      smoke({
        extra:
          "Not rendered (redirected to sign-in, so only the sign-in page was checked): `gms` `/desk`",
      }),
    ],
  });
  assert.equal(h.code(["7"]), EXIT.READY);
  assert.ok(has(h.out, 'ui_not_rendered="gms"'));
});

test("ui gate: coverage comes from the dev plan, not the PR", () => {
  const h = harness({ files: UI_FILES });
  const fake = fakeGh({ files: UI_FILES });
  // A plan that says nothing is covered would let it through; the dev plan decides.
  assert.ok(h.code(["7"]) === EXIT.BLOCKED);
  assert.equal(
    uiCheck(fake.gh, REPO, 7, HEAD, [], null).reason,
    "cannot load the coverage plan from origin/dev"
  );
});

test("loadDevPlan reads plan.mjs from origin/dev and null when unreadable", () => {
  const calls = [];
  const git = (args) => {
    calls.push(args.join(" "));
    return {
      status: 0,
      stdout: 'console.log(\'{"apps":[],"unsupported":["x"]}\')',
    };
  };
  const plan = loadDevPlan("/nowhere", { git });
  assert.ok(calls.includes("show origin/dev:scripts/ci/ui-smoke/plan.mjs"));
  assert.deepEqual(plan(["apps/web/x/a.ts"]).unsupported, ["x"]);
  assert.equal(
    loadDevPlan("/nowhere", { git: () => ({ status: 1, stdout: "" }) }),
    null
  );
});

test("ui gate: --no-ui-check warns, posts the reason, lands and is in the summary", () => {
  const h = harness({ files: UI_FILES });
  assert.equal(h.code(["7", "--no-ui-check", "copy only"]), EXIT.READY);
  assert.ok(has(h.out, "WARNING: UI check skipped (copy only)"));
  assert.ok(has(h.out, 'ui_check_skipped="copy only"'));
  const comments = posted(h.calls);
  assert.equal(comments.length, 1);
  assert.ok(comments[0].at(-1).includes("copy only"));
  assert.throws(() => parseArgs(["7", "--no-ui-check"]), TAKES_REASON);
});

test("ui gate: a dry run posts no override comment", () => {
  const h = harness({ files: UI_FILES });
  h.code(["7", "--dry-run", "--no-ui-check", "copy only"]);
  assert.equal(posted(h.calls).length, 0);
});

test("ui gate: an override that cannot be recorded does not merge", () => {
  const h = harness({ files: UI_FILES, commentFails: true });
  assert.equal(h.code(["7", "--no-ui-check", "copy only"]), EXIT.BLOCKED);
  assert.equal(h.landCalls.length, 0);
});

test("uiCheck reports unreadable files", () => {
  const gh = () => ({ status: 1, stderr: "x", stdout: "" });
  assert.match(uiCheck(gh, REPO, 7, HEAD, [], buildPlan).reason, CANNOT_READ);
});

const devSmoke = (text, runId = 4242) => ({
  body: `<!-- ui-smoke -->\n### ${text}\n[run](https://github.com/${REPO}/actions/runs/${runId})`,
  user: { login: "github-actions[bot]" },
});

test("hasBrowserCheck ties the smoke comment to the merged head", () => {
  const good = fakeGh({ runHead: HEAD }).gh;
  const stale = fakeGh({ runHead: H1 }).gh;
  const unreadable = fakeGh({ runHead: null }).gh;
  const passed = [devSmoke("UI smoke: 3 journeys passed")];
  assert.equal(hasBrowserCheck([], HEAD, good, REPO), false);
  assert.equal(hasBrowserCheck(passed, HEAD, good, REPO), true);
  assert.equal(hasBrowserCheck(passed, HEAD, stale, REPO), false);
  assert.equal(hasBrowserCheck(passed, HEAD, unreadable, REPO), "unknown");
  assert.equal(
    hasBrowserCheck(
      [{ body: "<!-- ui-smoke -->\n### UI smoke: ok", user: { login: "bot" } }],
      HEAD,
      good,
      REPO
    ),
    false
  );
  assert.equal(
    hasBrowserCheck(
      [
        {
          body: "<!-- ui-smoke -->\n### UI smoke: ok",
          user: { login: "github-actions[bot]" },
        },
      ],
      HEAD,
      good,
      REPO
    ),
    "unknown"
  );
  assert.equal(
    hasBrowserCheck([devSmoke("UI smoke: did not run")], HEAD, good, REPO),
    false
  );
  assert.equal(
    hasBrowserCheck(
      [devSmoke("UI smoke: no covered app changed")],
      HEAD,
      good,
      REPO
    ),
    false
  );
});

test("reviewRounds counts only trusted authors when given a list", () => {
  const rec = (head, login) => ({
    body: `Reviewer: r\nHead: ${head}\nVerdict: ok`,
    user: { login },
  });
  const comments = [rec(H1, "owner-a"), rec(H2, "stranger")];
  assert.equal(reviewRounds(comments), 2);
  assert.equal(reviewRounds(comments, new Set(["owner-a"])), 1);
});

test("parseArgs reads --trust", () => {
  assert.deepEqual(parseArgs(["7", "--trust", "A, b"]).trust, ["a", "b"]);
});

test("readRoles accepts a list or an object and never invents zero", () => {
  const dir = mkdtempSync(join(tmpdir(), "land-flow-tokens-"));
  const write = (name, data) => {
    const file = join(dir, name);
    writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data));
    return file;
  };
  const byRole = readRoles(
    write("a.json", {
      builder: { model: "m1", effort: "high", total_tokens: 900 },
    })
  );
  assert.deepEqual(byRole.roles, [
    { effort: "high", model: "m1", role: "builder", total_tokens: 900 },
  ]);
  assert.equal(
    readRoles(write("b.json", [{ model: "m", role: "reviewer" }])).roles.length,
    1
  );
  assert.equal(readRoles(undefined).roles, undefined);
  assert.equal(readRoles(join(dir, "missing.json")).roles, undefined);
  assert.equal(readRoles(write("c.json", "not json")).roles, undefined);
  assert.equal(
    readRoles(write("d.json", { builder: { total_tokens: -1, model: "m" } }))
      .roles,
    undefined
  );
});

test("a merge posts one PR run record with rounds, browser check and tokens", () => {
  const dir = mkdtempSync(join(tmpdir(), "land-flow-tokens-"));
  const file = join(dir, "tokens.json");
  writeFileSync(
    file,
    JSON.stringify({ builder: { model: "m1", total_tokens: 1200 } })
  );
  const h = harness({
    issueComments: [devSmoke("UI smoke: 2 journeys passed")],
  });
  assert.equal(h.code(["7", "--tokens-file", file]), EXIT.READY);
  assert.equal(h.posts.length, 1);
  assert.ok(h.posts[0].args.includes("POST"));
  const [record] = parseRecords(h.posts[0].body).records;
  assert.equal(record.kind, "pr");
  assert.equal(record.pr, 7);
  assert.equal(record.head, HEAD);
  assert.equal(record.browser_check, true);
  assert.equal(record.review_rounds, 0);
  assert.equal(record.roles[0].total_tokens, 1200);
  assert.ok(has(h.out, "tokens: recorded"));
});

test("without a tokens file the record says not recorded and has no roles", () => {
  const h = harness();
  h.code(["7"]);
  const [record] = parseRecords(h.posts[0].body).records;
  assert.equal(record.browser_check, false);
  assert.equal("roles" in record, false);
  assert.ok(has(h.out, "not recorded"));
});

test("a re-run reuses the first rounds and wall time for the same head", () => {
  const first = {
    browser_check: false,
    ci_rounds: 2,
    head: HEAD,
    kind: "pr",
    pr: 7,
    review_rounds: 1,
    wall_seconds: 900,
  };
  const prior = {
    body: formatRecord(first),
    id: 5,
    user: { login: ME },
  };
  const h = harness({ issueComments: [prior] });
  h.code(["7"]);
  const [record] = parseRecords(h.posts[0].body).records;
  assert.equal(record.ci_rounds, 2);
  assert.equal(record.review_rounds, 1);
  assert.equal(record.wall_seconds, 900);
});

test("an existing record by this account is updated, not duplicated", () => {
  const prior = {
    body: `<!-- agent-run:v1 -->\nold\n\n\`\`\`json\n{ "kind": "pr" }\n\`\`\`\n`,
    id: 99,
    user: { login: ME },
  };
  const h = harness({ issueComments: [prior] });
  h.code(["7"]);
  assert.equal(h.posts.length, 1);
  assert.ok(h.posts[0].args.includes("PATCH"));
  assert.ok(h.posts[0].args.some((a) => a.endsWith("/comments/99")));
});

test("nothing is recorded for a dry run or a blocked merge", () => {
  const dry = harness();
  dry.code(["7", "--dry-run"]);
  assert.equal(dry.posts.length, 0);
  const blocked = harness({}, { land: () => EXIT.BLOCKED });
  blocked.code(["7"]);
  assert.equal(blocked.posts.length, 0);
});

test("a PR still in the merge queue stops with QUEUED: no record, no dev wait, no clean", () => {
  let cleaned = false;
  const h = harness(
    {},
    {
      cleaner: () => {
        cleaned = true;
        return { removed: [], why: "" };
      },
      land: (_a, deps) => {
        deps.log(
          "Verdict\nGate: PASS (review-gate exit 0)\nQUEUED: the PR is still in the merge queue after 9 min"
        );
        return EXIT.WAIT;
      },
    }
  );
  assert.equal(h.code(["7"]), EXIT.WAIT);
  assert.ok(has(h.out, "[merge] QUEUED"));
  assert.ok(has(h.out, "outcome=queued"));
  assert.equal(h.posts.length, 0);
  assert.equal(cleaned, false);
});
