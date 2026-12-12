import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  buildPlan,
  ensureSkillsLink,
  guidance,
  huskyBin,
  mainRootFrom,
  parseArgs,
  restoreHooksPath,
  worktreePath,
} from "./new-worktree.mjs";

const OUTSIDE = /outside the worktree/u;
const HOME = "/home/agent";
const MAIN = "/home/agent/grenmet";

test("a topic alone gets the default branch and base", () => {
  const { options } = parseArgs(["3313-gate"]);
  assert.equal(options.topic, "3313-gate");
  assert.equal(options.branch, "task/3313-gate");
  assert.equal(options.base, "origin/dev");
  assert.equal(options.install, false);
});

test("flags and values are read in any order", () => {
  const { options } = parseArgs([
    "--install",
    "--branch",
    "feat/x",
    "t1",
    "--api",
    "--dry-run",
    "--base",
    "origin/staging",
  ]);
  assert.deepEqual(
    [options.topic, options.branch, options.base],
    ["t1", "feat/x", "origin/staging"]
  );
  assert.ok(options.install && options.api && options.dryRun);
});

test("bad arguments are refused", () => {
  for (const argv of [
    [],
    ["a", "b"],
    ["--nope", "a"],
    ["../escape"],
    ["a/b"],
    ["a..b"],
    ["-x"],
    ["a", "--branch"],
    ["a", "--branch", "--install"],
    ["a", "--branch", "bad..name"],
    ["a", "--branch", "ends/"],
    ["a", "--base", "../x"],
    // Only origin/* bases are trusted (#3338).
    ["a", "--base", "main"],
    ["a", "--base", "feat/x"],
    ["a", "--base", "upstream/dev"],
    ["a", "--base", "origin/-x"],
    ["a", "--base", "origin/"],
  ]) {
    assert.ok(parseArgs(argv).error, JSON.stringify(argv));
  }
});

test("the worktree path sits under ~/worktrees/<repo>/<topic>", () => {
  assert.equal(
    worktreePath({ home: HOME, mainRoot: MAIN, topic: "t1" }),
    "/home/agent/worktrees/grenmet/t1"
  );
  assert.equal(mainRootFrom("/home/agent/grenmet/.git", "/x"), MAIN);
  assert.equal(mainRootFrom(".git", MAIN), MAIN);
});

test("the plan fetches, adds the worktree from the base, and installs only on request", () => {
  const plain = buildPlan({
    home: HOME,
    mainRoot: MAIN,
    options: parseArgs(["t1"]).options,
  });
  assert.equal(plain.path, "/home/agent/worktrees/grenmet/t1");
  assert.deepEqual(
    plain.steps.map((s) => s.args.slice(2, 4)),
    [
      ["fetch", "-q"],
      ["worktree", "add"],
    ]
  );
  assert.deepEqual(plain.steps[0].args.slice(-3), [
    "--end-of-options",
    "origin",
    "dev",
  ]);
  assert.deepEqual(plain.steps[1].args.slice(4), [
    "--no-track",
    "-b",
    "task/t1",
    plain.path,
    "refs/remotes/origin/dev",
  ]);
  const full = buildPlan({
    home: HOME,
    mainRoot: MAIN,
    options: parseArgs(["t1", "--install", "--api"]).options,
  });
  const heavy = full.steps.slice(2);
  assert.equal(heavy.length, 3);
  for (const step of heavy) {
    assert.ok(step.cmd.endsWith("/.local/bin/heavy"));
    assert.equal(step.cwd, full.path);
  }
  assert.deepEqual(heavy[0].args, ["pnpm", "install", "--frozen-lockfile"]);
  assert.equal(heavy[2].args[0], "uv");
});

test("a tag or local branch named origin/dev cannot win over the remote ref", (t) => {
  const root = mkdtempSync(join(tmpdir(), "new-worktree-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const run = (...args) => {
    const r = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  run("init", "-q");
  run("config", "user.email", "t@example.com");
  run("config", "user.name", "t");
  run("commit", "-q", "--allow-empty", "-m", "remote");
  const remote = run("rev-parse", "HEAD");
  run("update-ref", "refs/remotes/origin/dev", remote);
  run("commit", "-q", "--allow-empty", "-m", "decoy");
  const decoy = run("rev-parse", "HEAD");
  run("tag", "origin/dev", decoy);
  run("branch", "origin/dev", decoy);
  const { path, steps } = buildPlan({
    home: join(root, "home"),
    mainRoot: root,
    options: parseArgs(["t1"]).options,
  });
  const add = steps[1].args.slice(2);
  run(...add);
  assert.equal(
    spawnSync("git", ["-C", path, "rev-parse", "HEAD"], {
      encoding: "utf8",
    }).stdout.trim(),
    remote
  );
});

test("husky comes only from the main checkout, never the worktree", () => {
  const main = "/m/node_modules/.bin/husky";
  assert.equal(
    huskyBin({ exists: () => true, mainRoot: "/m", path: "/w" }),
    main
  );
  const seen = [];
  assert.equal(
    huskyBin({
      exists: (p) => {
        seen.push(p);
        return false;
      },
      mainRoot: "/m",
      path: "/w",
    }),
    null
  );
  assert.deepEqual(seen, [main]);
});

function fakeGit(initial) {
  const state = { calls: [], value: initial };
  const git = (args) => {
    state.calls.push(args);
    if (args[1] === "--get") return state.value;
    state.value = args[2];
    return "";
  };
  return { git, state };
}

test("an absolute hooks path that husky reset is put back", () => {
  const { git, state } = fakeGit(".husky/_");
  assert.equal(restoreHooksPath({ before: "/repo/.husky/_", git }), true);
  assert.equal(state.value, "/repo/.husky/_");
});

test("an absolute hooks path husky left alone is not rewritten", () => {
  const { git, state } = fakeGit("/repo/.husky/_");
  assert.equal(restoreHooksPath({ before: "/repo/.husky/_", git }), false);
  assert.equal(state.calls.length, 1);
});

test("a relative or unset hooks path is never restored", () => {
  for (const before of ["", ".husky/_"]) {
    const { git, state } = fakeGit("x");
    assert.equal(restoreHooksPath({ before, git }), false);
    assert.equal(state.calls.length, 0);
  }
});

test("a symlinked .agents that points outside the worktree is refused", (t) => {
  const root = mkdtempSync(join(tmpdir(), "new-worktree-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const outside = join(root, "outside");
  const tree = join(root, "tree");
  mkdirSync(join(outside, "skills"), { recursive: true });
  writeFileSync(join(outside, "skills", "keep.txt"), "x");
  mkdirSync(tree);
  symlinkSync(outside, join(tree, ".agents"));
  assert.throws(() => ensureSkillsLink(tree), OUTSIDE);
  assert.ok(existsSync(join(outside, "skills", "keep.txt")));
});

test("the skills link is restored when it is missing or a plain folder", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "new-worktree-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  mkdirSync(join(dir, ".agents", "skills"), { recursive: true });
  writeFileSync(join(dir, ".agents", "skills", "stale.txt"), "x");
  assert.equal(ensureSkillsLink(dir), true);
  assert.equal(
    readlinkSync(join(dir, ".agents", "skills")),
    "../.claude/skills"
  );
  assert.equal(ensureSkillsLink(dir), false);
});

test("the guidance names the worktree, the API env script and the install state", () => {
  const text = guidance("/p", { branch: "b", install: false }).join("\n");
  assert.ok(text.includes("api-env.sh"));
  assert.ok(text.includes("dependencies not installed"));
  const done = guidance("/p", { branch: "b", install: true }).join("\n");
  assert.ok(done.includes("dependencies installed"));
});
