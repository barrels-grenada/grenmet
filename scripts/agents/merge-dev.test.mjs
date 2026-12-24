import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { findHeads, isGenerated, mergeDev } from "./merge-dev.mjs";

const OPENAPI = "apps/api/fastapi/openapi.json";
const GEN = "packages/api-client/src/gen/index.ts";
const ROUTES = "docs/api/routes.md";
const RE_NO_CONFLICTS = /no conflicts/u;
const RE_REGENERATED = /regenerated 3 generated file/u;
const RE_OPENAPI = /openapi/u;
const RE_EXPORT_FAILED = /"openapi export" failed/u;
const RE_TWO_HEADS = /two heads/u;
const RE_IDS = /rev_dev and rev_task|rev_task and rev_dev/u;
const RE_REPOINTED = /re-pointed .*b_task\.py|re-pointed .*task\.py/u;
const RE_PARENT_DEV = /down_revision = "rev_dev"/u;
const RE_REVISES_DEV = /Revises: rev_dev/u;
const RE_UNDONE = /re-point failed .*undone/u;
const RE_NOT_AUTO = /Not auto-edited/u;
const RE_PARENT_KEPT = /down_revision = "rev_a"/u;
const RE_HAND = /hand-written conflicts in: src\/app\.txt/u;
const RE_MARKERS = /conflict marker|--check/u;
const RE_REPARENT = /Re-parent .*c_task\.py/u;
const RE_REBUILT = /rebuilt the API client/u;
const RE_BUILD_FAILED = /merged origin\/dev.*client build failed/u;
const HAND = "src/app.txt";
const VERSIONS = "apps/api/fastapi/alembic/versions";

function git(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function write(cwd, file, text) {
  mkdirSync(dirname(join(cwd, file)), { recursive: true });
  writeFileSync(join(cwd, file), text);
}

function migration(rev, down) {
  return `revision = "${rev}"\ndown_revision = ${down === null ? "None" : `"${down}"`}\n`;
}

function commitAll(cwd, msg) {
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "-m", msg);
}

// A bare origin with a seed, plus a clone on a task branch.
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "merge-dev-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const origin = join(root, "origin.git");
  git(root, "init", "-q", "--bare", "-b", "dev", origin);
  const work = join(root, "work");
  git(root, "clone", "-q", origin, work);
  git(work, "config", "user.email", "t@example.com");
  git(work, "config", "user.name", "t");
  write(work, OPENAPI, '{"v":0}\n');
  write(work, GEN, "gen 0\n");
  write(work, ROUTES, "routes 0\n");
  write(work, HAND, "line\n");
  write(work, `${VERSIONS}/a.py`, migration("rev_a", null));
  commitAll(work, "seed");
  git(work, "push", "-q", "origin", "HEAD:dev");
  git(work, "fetch", "-q", "origin");
  git(work, "checkout", "-q", "-b", "task");
  // Advance dev through a second clone.
  const other = join(root, "other");
  git(root, "clone", "-q", "-b", "dev", origin, other);
  git(other, "config", "user.email", "t@example.com");
  git(other, "config", "user.name", "t");
  return { other, work };
}

function pushDev(other) {
  git(other, "push", "-q", "origin", "HEAD:dev");
}

const stubRunner =
  (calls) =>
  (cmd, args, { cwd }) => {
    calls.push(`${cmd} ${args[0]}`);
    if (cmd === "pnpm" && args[0] === "generate:api-client") {
      writeFileSync(join(cwd, GEN), "gen regenerated\n");
    }
    return 0;
  };

test("isGenerated knows the generated paths", () => {
  assert.ok(isGenerated(OPENAPI));
  assert.ok(isGenerated("packages/api-client/src/gen/x/y.ts"));
  assert.ok(isGenerated(ROUTES));
  assert.ok(!isGenerated("docs/api/contracts.md"));
  assert.ok(!isGenerated(HAND));
});

test("clean merge needs no regeneration", (t) => {
  const { other, work } = fixture(t);
  write(other, "dev-only.txt", "x\n");
  commitAll(other, "dev change");
  pushDev(other);
  write(work, "task-only.txt", "y\n");
  commitAll(work, "task change");
  const calls = [];
  const r = mergeDev({ cwd: work, runner: stubRunner(calls) });
  assert.equal(r.code, 0, r.message);
  assert.match(r.message, RE_NO_CONFLICTS);
  assert.deepEqual(calls, []);
  assert.ok(existsSync(join(work, "dev-only.txt")));
});

test("generated-only conflict is resolved by regenerating", (t) => {
  const { other, work } = fixture(t);
  write(other, OPENAPI, '{"v":"dev"}\n');
  write(other, GEN, "gen dev\n");
  write(other, ROUTES, "routes dev\n");
  commitAll(other, "dev contract");
  pushDev(other);
  write(work, OPENAPI, '{"v":"task"}\n');
  write(work, GEN, "gen task\n");
  write(work, ROUTES, "routes task\n");
  commitAll(work, "task contract");
  const calls = [];
  const r = mergeDev({ cwd: work, runner: stubRunner(calls) });
  assert.equal(r.code, 0, r.message);
  assert.match(r.message, RE_REGENERATED);
  assert.deepEqual(calls, [
    "bash ../../../scripts/agents/api-env.sh",
    "pnpm generate:api-client",
    "pnpm generate:api-routes",
    "node scripts/docs/env-reference.mjs",
  ]);
  assert.equal(readFileSync(join(work, GEN), "utf8"), "gen regenerated\n");
  assert.equal(readFileSync(join(work, OPENAPI), "utf8"), '{"v":"dev"}\n');
  assert.equal(git(work, "status", "--porcelain"), "");
  assert.equal(
    git(work, "rev-list", "--parents", "-n1", "HEAD").split(" ").length,
    3
  );
});

// dev changes the client, and this checkout has the client's packages.
function clientChange(t) {
  const { other, work } = fixture(t);
  write(work, ".git/info/exclude", "node_modules\n");
  mkdirSync(join(work, "packages/api-client/node_modules"));
  write(other, GEN, "gen dev\n");
  commitAll(other, "dev client");
  pushDev(other);
  return work;
}

test("a merge that changes the API client builds it again", (t) => {
  const work = clientChange(t);
  const calls = [];
  const r = mergeDev({
    cwd: work,
    runner: (cmd, args) => {
      calls.push([cmd, ...args].join(" "));
      return 0;
    },
  });
  assert.equal(r.code, 0);
  assert.match(r.message, RE_REBUILT);
  assert.deepEqual(calls, ["pnpm --filter @barrelsgd/api-client run build"]);
});

test("the client is built again after a conflict, and when two heads remain", (t) => {
  const work = clientChange(t);
  write(work, GEN, "gen task\n");
  commitAll(work, "task client");
  const conflict = mergeDev({ cwd: work, runner: stubRunner([]) });
  assert.equal(conflict.code, 0);
  assert.match(conflict.message, RE_REBUILT);

  const second = clientChange(t);
  write(second, `${VERSIONS}/b.py`, migration("rev_b", "rev_a"));
  write(second, `${VERSIONS}/c.py`, migration("rev_c", "rev_a"));
  commitAll(second, "two heads");
  const { r } = quiet(() => mergeDev({ cwd: second, runner: stubRunner([]) }));
  assert.equal(r.code, 1);
  assert.match(r.message, RE_TWO_HEADS);
  assert.match(r.message, RE_REBUILT);
});

test("a failed client build is reported and keeps the merge", (t) => {
  const work = clientChange(t);
  const r = mergeDev({ cwd: work, runner: () => 1 });
  assert.equal(r.code, 1);
  assert.match(r.message, RE_BUILD_FAILED);
  assert.equal(readFileSync(join(work, GEN), "utf8"), "gen dev\n");
  assert.equal(git(work, "status", "--porcelain"), "");
});

test("no client build when the client did not change or is not installed", (t) => {
  const { other, work } = fixture(t);
  write(work, ".git/info/exclude", "node_modules\n");
  const installed = join(work, "packages/api-client/node_modules");
  mkdirSync(installed);
  write(other, "dev-only.txt", "x\n");
  commitAll(other, "dev change");
  pushDev(other);
  const calls = [];
  assert.equal(mergeDev({ cwd: work, runner: stubRunner(calls) }).code, 0);
  rmSync(installed, { recursive: true });
  write(other, GEN, "gen dev\n");
  commitAll(other, "dev client");
  pushDev(other);
  assert.equal(mergeDev({ cwd: work, runner: stubRunner(calls) }).code, 0);
  assert.deepEqual(calls, []);
});

test("a hand-written conflict leaves the merge in progress", (t) => {
  const { other, work } = fixture(t);
  write(other, OPENAPI, '{"v":"dev"}\n');
  write(other, HAND, "dev line\n");
  commitAll(other, "dev");
  pushDev(other);
  write(work, OPENAPI, '{"v":"task"}\n');
  write(work, HAND, "task line\n");
  commitAll(work, "task");
  const calls = [];
  const r = mergeDev({ cwd: work, runner: stubRunner(calls) });
  assert.equal(r.code, 1);
  assert.match(r.message, RE_HAND);
  assert.doesNotMatch(r.message, RE_OPENAPI);
  assert.deepEqual(calls, []);
  assert.ok(existsSync(join(work, ".git", "MERGE_HEAD")));
});

test("a failing generator leaves the merge in progress", (t) => {
  const { other, work } = fixture(t);
  write(other, ROUTES, "routes dev\n");
  commitAll(other, "dev");
  pushDev(other);
  write(work, ROUTES, "routes task\n");
  commitAll(work, "task");
  const r = mergeDev({ cwd: work, runner: () => 1 });
  assert.equal(r.code, 1);
  assert.match(r.message, RE_EXPORT_FAILED);
  assert.ok(existsSync(join(work, ".git", "MERGE_HEAD")));
});

function quiet(fn) {
  const errors = [];
  const original = console.error;
  console.error = (m) => errors.push(m);
  try {
    return { errors, r: fn() };
  } finally {
    console.error = original;
  }
}

function docMigration(rev, down) {
  return `"""Task.\n\nRevision ID: ${rev}\nRevises: ${down}\n"""\n${migration(rev, down)}`;
}

test("one branch head file is re-pointed onto dev's head and dated today", (t) => {
  const { other, work } = fixture(t);
  write(other, `${VERSIONS}/2026-12-10_dev.py`, migration("rev_dev", "rev_a"));
  commitAll(other, "dev migration");
  pushDev(other);
  write(
    work,
    `${VERSIONS}/2026-12-01_task.py`,
    docMigration("rev_task", "rev_a")
  );
  commitAll(work, "task migration");
  const { r } = quiet(() =>
    mergeDev({ cwd: work, now: new Date(2026, 11, 16), runner: () => 0 })
  );
  assert.equal(r.code, 0, r.message);
  assert.match(r.message, RE_REPOINTED);
  assert.equal(findHeads(work).length, 0);
  assert.ok(!existsSync(join(work, VERSIONS, "2026-12-01_task.py")));
  const text = readFileSync(join(work, VERSIONS, "2026-12-16_task.py"), "utf8");
  assert.match(text, RE_PARENT_DEV);
  assert.match(text, RE_REVISES_DEV);
  assert.equal(git(work, "status", "--porcelain"), "");
});

test("a head file already dated today or later keeps its name", (t) => {
  const { other, work } = fixture(t);
  write(other, `${VERSIONS}/b_dev.py`, migration("rev_dev", "rev_a"));
  commitAll(other, "dev migration");
  pushDev(other);
  write(
    work,
    `${VERSIONS}/2026-12-20_task.py`,
    docMigration("rev_task", "rev_a")
  );
  commitAll(work, "task migration");
  const { r } = quiet(() =>
    mergeDev({ cwd: work, now: new Date(2026, 11, 16), runner: () => 0 })
  );
  assert.equal(r.code, 0, r.message);
  assert.ok(existsSync(join(work, VERSIONS, "2026-12-20_task.py")));
});

test("re-pointing also works while generated files conflict", (t) => {
  const { other, work } = fixture(t);
  write(other, `${VERSIONS}/b_dev.py`, migration("rev_dev", "rev_a"));
  write(other, ROUTES, "routes dev\n");
  commitAll(other, "dev migration");
  pushDev(other);
  write(work, `${VERSIONS}/b_task.py`, migration("rev_task", "rev_a"));
  write(work, ROUTES, "routes task\n");
  commitAll(work, "task migration");
  const { r } = quiet(() =>
    mergeDev({ cwd: work, now: new Date(2026, 11, 16), runner: stubRunner([]) })
  );
  assert.equal(r.code, 0, r.message);
  assert.equal(findHeads(work).length, 0);
  assert.equal(git(work, "status", "--porcelain"), "");
});

test("a failed re-point is undone and reported as attempted", (t) => {
  const { other, work } = fixture(t);
  // dev already has a file at the name the re-dated branch file would take
  write(other, `${VERSIONS}/2026-12-16_task.py`, migration("rev_dev", "rev_a"));
  commitAll(other, "dev migration");
  pushDev(other);
  const original = docMigration("rev_task", "rev_a");
  write(work, `${VERSIONS}/2026-12-01_task.py`, original);
  commitAll(work, "task migration");
  const { errors, r } = quiet(() =>
    mergeDev({ cwd: work, now: new Date(2026, 11, 16), runner: () => 0 })
  );
  assert.equal(r.code, 1);
  assert.match(r.message, RE_TWO_HEADS);
  assert.match(errors[0], RE_UNDONE);
  assert.doesNotMatch(errors[0], RE_NOT_AUTO);
  assert.equal(
    readFileSync(join(work, VERSIONS, "2026-12-01_task.py"), "utf8"),
    original
  );
  assert.equal(git(work, "status", "--porcelain"), "");
});

test("revision ids with replacement patterns stay literal", (t) => {
  const { other, work } = fixture(t);
  write(other, `${VERSIONS}/b_dev.py`, migration("rev$&dev$1", "rev_a"));
  commitAll(other, "dev migration");
  pushDev(other);
  write(work, `${VERSIONS}/b_task.py`, docMigration("rev_task", "rev_a"));
  commitAll(work, "task migration");
  const { r } = quiet(() => mergeDev({ cwd: work, runner: () => 0 }));
  assert.equal(r.code, 0, r.message);
  const text = readFileSync(join(work, VERSIONS, "b_task.py"), "utf8");
  assert.ok(text.includes(`down_revision = "rev$&dev$1"`));
  assert.ok(text.includes("Revises: rev$&dev$1"));
});

test("two Alembic heads are reported when the branch added two files", (t) => {
  const { other, work } = fixture(t);
  write(other, `${VERSIONS}/b_dev.py`, migration("rev_dev", "rev_a"));
  commitAll(other, "dev migration");
  pushDev(other);
  write(work, `${VERSIONS}/b_task.py`, migration("rev_task", "rev_a"));
  write(work, `${VERSIONS}/c_task.py`, migration("rev_task2", "rev_task"));
  commitAll(work, "task migrations");
  const { errors, r } = quiet(() => mergeDev({ cwd: work, runner: () => 0 }));
  assert.equal(r.code, 1);
  assert.match(r.message, RE_TWO_HEADS);
  assert.match(errors[0], RE_IDS);
  assert.match(errors[0], RE_REPARENT);
  assert.equal(findHeads(work).length, 1);
  assert.match(
    readFileSync(join(work, VERSIONS, "b_task.py"), "utf8"),
    RE_PARENT_KEPT
  );
});

function mixedConflict(t) {
  const { other, work } = fixture(t);
  write(other, ROUTES, "routes dev\n");
  write(other, HAND, "dev line\n");
  commitAll(other, "dev");
  pushDev(other);
  write(work, ROUTES, "routes task\n");
  write(work, HAND, "task line\n");
  commitAll(work, "task");
  assert.equal(mergeDev({ cwd: work, runner: () => 0 }).code, 1);
  return { other, work };
}

test("a re-run refuses staged conflict markers", (t) => {
  const { work } = mixedConflict(t);
  git(work, "add", HAND); // staged with markers still inside
  const calls = [];
  const r = mergeDev({ cwd: work, runner: stubRunner(calls) });
  assert.equal(r.code, 1);
  assert.match(r.message, RE_MARKERS);
  assert.ok(existsSync(join(work, ".git", "MERGE_HEAD")));
});

test("a re-run resumes against MERGE_HEAD without fetching again", (t) => {
  const { other, work } = mixedConflict(t);
  write(other, "newer.txt", "newer\n");
  commitAll(other, "dev moved on");
  pushDev(other);
  write(work, HAND, "resolved\n");
  git(work, "add", HAND);
  const r = mergeDev({ cwd: work, runner: stubRunner([]) });
  assert.equal(r.code, 0, r.message);
  assert.ok(!existsSync(join(work, "newer.txt")));
  assert.equal(git(work, "status", "--porcelain"), "");
});

test("running from a subdirectory still scans every Alembic head", (t) => {
  const { other, work } = fixture(t);
  write(other, `${VERSIONS}/b_dev.py`, migration("rev_dev", "rev_a"));
  commitAll(other, "dev migration");
  pushDev(other);
  write(work, `${VERSIONS}/b_task.py`, migration("rev_task", "rev_a"));
  commitAll(work, "task migration");
  const { r } = quiet(() =>
    mergeDev({ cwd: join(work, "docs"), runner: () => 0 })
  );
  assert.equal(r.code, 0, r.message);
  assert.match(r.message, RE_REPOINTED);
  assert.equal(findHeads(work).length, 0);
});
