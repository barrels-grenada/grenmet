import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { formatPlan, plan } from "./migration-order.mjs";
import { parseArgs, readGit, rehearse } from "./stack-check.mjs";

const MAIN = "apps/api/fastapi/alembic/versions";
const WEATHER = "apps/api/fastapi/src/wxwatch/migrations/versions";
const HEADS = /more than one Alembic head/u;
const CONFLICTS = /has conflicts/u;
const INCOMPLETE = /incomplete argument/u;
const USAGE = /Usage/u;
const CONFLICT_FILE = "src/app.txt";
const migration = (rev, parent = null) =>
  `revision = "${rev}"\ndown_revision = ${parent ? `"${parent}"` : "None"}\n`;

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "stack-check-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const git = (...args) => readGit(cwd, args).trim();
  git("init", "-q", "-b", "start");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "commit.gpgSign", "false");
  git("commit", "-q", "--allow-empty", "-m", "start");
  function branch(name, from, files) {
    git("switch", "-q", "-c", name, from);
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(cwd, file)), { recursive: true });
      writeFileSync(join(cwd, file), text);
    }
    git("add", "-A");
    git("commit", "-q", "-m", name);
  }
  branch("dev", "start", {
    [`${MAIN}/a.py`]: migration("a"),
    [`${WEATHER}/a.py`]: migration("a"),
    [CONFLICT_FILE]: "first\n",
  });
  const options = (...names) => ({ base: "dev", cwd, fetch: false, names });
  return { branch, git, options };
}

test("each branch is tried on top of the successful ones before it", (t) => {
  const { branch, git, options } = fixture(t);
  branch("one", "dev", { [`${MAIN}/b.py`]: migration("b", "a") });
  branch("two", "dev", { [`${MAIN}/c.py`]: migration("c", "a") });
  branch("three", "dev", { [CONFLICT_FILE]: "third\n" });
  branch("four", "dev", { [CONFLICT_FILE]: "fourth\n" });
  const before = git("for-each-ref");
  const checkout = git("branch", "--show-current");

  for (const name of ["one", "two", "three", "four"])
    assert.equal(rehearse(options(name))[0].state, "LANDS", name);
  const rows = rehearse(options("one", "two", "three", "four", "dev"));
  assert.deepEqual(
    rows.map(({ state }) => state),
    ["LANDS", "REPAIR", "LANDS", "REPAIR", "IN"]
  );
  assert.match(rows[1].problem, HEADS);
  assert.match(rows[3].problem, CONFLICTS);
  assert.equal(git("for-each-ref"), before);
  assert.equal(git("branch", "--show-current"), checkout);
  assert.equal(git("status", "--porcelain"), "");
});

test("the first new migration follows the previous branch in its own database", (t) => {
  const { branch, git, options } = fixture(t);
  branch("one", "dev", { [`${MAIN}/b.py`]: migration("b", "a") });
  branch("two", "dev", {
    [`${MAIN}/c.py`]: migration("c", "a"),
    [`${MAIN}/d.py`]: migration("d", "c"),
    [`${WEATHER}/c.py`]: migration("c", "a"),
  });
  branch("three", "two", {
    [`${MAIN}/e.py`]: migration("e", "d"),
    [`${WEATHER}/d.py`]: migration("d", "c"),
  });
  branch("four", "dev", { [`${MAIN}/f.py`]: migration("f", "a") });
  const [one, two, three, four] = plan(options("one", "two", "three", "four"));
  assert.deepEqual(one.changes, []);
  assert.deepEqual(two.changes, [{ file: `${MAIN}/c.py`, from: "a", to: "b" }]);
  assert.deepEqual(three.changes, []);
  assert.deepEqual(three.problems, []);
  assert.deepEqual(four.changes, [
    { file: `${MAIN}/f.py`, from: "a", to: "e" },
  ]);
  assert.ok(
    formatPlan(two).includes(`${MAIN}/c.py: down_revision a becomes b`)
  );
  assert.equal(git("status", "--porcelain"), "");
});

test("multiple new migration roots require review before the branch is included", (t) => {
  const { branch, options } = fixture(t);
  branch("split", "dev", {
    [`${MAIN}/b.py`]: migration("b", "a"),
    [`${MAIN}/c.py`]: migration("c", "a"),
  });
  branch("next", "dev", { [`${MAIN}/d.py`]: migration("d", "a") });
  const [split, next] = plan(options("split", "next"));
  assert.deepEqual(split.problems, [
    `${MAIN}: new migrations have multiple starting points`,
  ]);
  assert.deepEqual(next.changes, []);
  assert.deepEqual(next.problems, []);
});

test("local rehearsals accept ordered refs and reject missing arguments", () => {
  assert.deepEqual(
    parseArgs(["one", "--base", "dev", "two", "--no-fetch"], "stack-check.mjs"),
    {
      base: "dev",
      fetch: false,
      names: ["one", "two"],
    }
  );
  assert.throws(() => parseArgs([], "stack-check.mjs"), USAGE);
  assert.throws(() => parseArgs(["--base"], "migration-order.mjs"), INCOMPLETE);
});
