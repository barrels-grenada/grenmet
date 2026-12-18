import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { findHeadsInTree } from "./merge-dev.mjs";
import {
  generatedOverlap,
  isGeneratedPath,
  mergeResultProblem,
} from "./merge-result.mjs";

const VERSIONS = "apps/api/fastapi/alembic/versions";
const OPENAPI = "apps/api/fastapi/openapi.json";
const GEN = "packages/api-client/src/gen/index.ts";
const RE_HEADS = /more than one Alembic head.*merge-dev\.mjs/u;
const RE_CONFLICT = /conflicts with origin\/dev/u;
const RE_STALE = /both changed generated files.*merge-dev\.mjs/u;

function git(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
function write(cwd, file, text) {
  mkdirSync(dirname(join(cwd, file)), { recursive: true });
  writeFileSync(join(cwd, file), text);
}
const migration = (rev, down) =>
  `revision = "${rev}"\ndown_revision = ${down === null ? "None" : `"${down}"`}\n`;
function commitAll(cwd, msg) {
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "-m", msg);
}

// A repo with a seed on `origin/dev` (a local ref, so no network) and a
// branch `task` forked from it.
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "merge-result-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  git(root, "init", "-q", "-b", "dev");
  git(root, "config", "user.email", "t@example.com");
  git(root, "config", "user.name", "t");
  write(root, `${VERSIONS}/a.py`, migration("rev_a", null));
  write(root, OPENAPI, '{"v":0}\n');
  write(root, GEN, "gen 0\n");
  write(root, "src/app.txt", "line\n");
  commitAll(root, "seed");
  git(root, "switch", "-q", "-c", "task");
  const advanceDev = (fn) => {
    git(root, "switch", "-q", "dev");
    fn();
    commitAll(root, "dev change");
    git(root, "update-ref", "refs/remotes/origin/dev", "HEAD");
    git(root, "switch", "-q", "task");
  };
  git(root, "update-ref", "refs/remotes/origin/dev", "dev");
  return { advanceDev, root };
}

const check = (root) =>
  mergeResultProblem({
    base: "origin/dev",
    cwd: root,
    fetch: false,
    head: git(root, "rev-parse", "HEAD"),
    number: 1,
  });

test("a PR that touches nothing generated while dev moves on is fine", (t) => {
  const { advanceDev, root } = fixture(t);
  write(root, "src/pr.txt", "x\n");
  commitAll(root, "pr");
  advanceDev(() => write(root, "src/dev.txt", "y\n"));
  assert.equal(check(root), "");
});

test("two PRs that each add a migration on the same parent: two heads in the merge tree", (t) => {
  const { advanceDev, root } = fixture(t);
  write(root, `${VERSIONS}/b_task.py`, migration("rev_task", "rev_a"));
  commitAll(root, "pr migration");
  advanceDev(() =>
    write(root, `${VERSIONS}/b_dev.py`, migration("rev_dev", "rev_a"))
  );
  const problem = check(root);
  assert.match(problem, RE_HEADS);
  assert.ok(problem.includes("rev_task") && problem.includes("rev_dev"));
});

test("dev and the PR both changed generated files: stale even when git merges cleanly", (t) => {
  const { advanceDev, root } = fixture(t);
  write(root, GEN, "gen from pr\n");
  commitAll(root, "pr regenerated the client");
  advanceDev(() => write(root, OPENAPI, '{"v":1}\n'));
  assert.match(check(root), RE_STALE);
});

test("only dev changed generated files: fine", (t) => {
  const { advanceDev, root } = fixture(t);
  write(root, "src/pr.txt", "x\n");
  commitAll(root, "pr");
  advanceDev(() => write(root, OPENAPI, '{"v":1}\n'));
  assert.equal(check(root), "");
});

test("a conflicting merge result is refused", (t) => {
  const { advanceDev, root } = fixture(t);
  write(root, "src/app.txt", "pr\n");
  commitAll(root, "pr");
  advanceDev(() => write(root, "src/app.txt", "dev\n"));
  assert.match(check(root), RE_CONFLICT);
});

test("fails closed: an unknown head is a problem, never a pass", (t) => {
  const { root } = fixture(t);
  const problem = mergeResultProblem({
    base: "origin/dev",
    cwd: root,
    fetch: false,
    head: "f".repeat(40),
    number: 1,
  });
  assert.ok(problem.length > 0);
});

test("generated path rules", () => {
  for (const p of [
    `${VERSIONS}/x.py`,
    OPENAPI,
    GEN,
    "docs/api/routes.md",
    "apps/api/fastapi/tests/endpoint_ledger_allowlist.txt",
  ])
    assert.ok(isGeneratedPath(p), p);
  assert.ok(!isGeneratedPath("docs/api/contracts.md"));
  assert.equal(generatedOverlap([OPENAPI], ["src/a.ts"]), null);
  assert.deepEqual(generatedOverlap([OPENAPI], [GEN]), {
    dev: [OPENAPI],
    pr: [GEN],
  });
});

test("findHeadsInTree reads a git tree, not the working directory", (t) => {
  const { root } = fixture(t);
  write(root, `${VERSIONS}/b.py`, migration("rev_b", "rev_a"));
  write(root, `${VERSIONS}/c.py`, migration("rev_c", "rev_a"));
  commitAll(root, "two heads");
  rmSync(join(root, VERSIONS, "c.py"));
  const heads = findHeadsInTree(root, "HEAD");
  assert.equal(heads.length, 1);
  assert.deepEqual(heads[0].heads.map((h) => h.rev).sort(), ["rev_b", "rev_c"]);
  assert.deepEqual(findHeadsInTree(root, "HEAD~1"), []);
  assert.throws(() => findHeadsInTree(root, "no-such-ref"));
});
