import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { mergeResultProblem } from "./merge-result.mjs";
import {
  formatRow,
  handWrittenLines,
  parseArgs,
  rehearse,
} from "./stack-check.mjs";

const VERSIONS = "apps/api/fastapi/alembic/versions";
const OPENAPI = "apps/api/fastapi/openapi.json";
const CONFLICT = /has conflicts/u;
const HEADS = /more than one Alembic head/u;
const STALE = /both changed generated files/u;
const USAGE = /Usage/u;
const UNKNOWN = /Unknown argument/u;
const NOTE = /^LANDS .*contains lower; land\.mjs will ask/u;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "stack-check-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  // A branch from `from` with these files written and committed.
  const branch = (name, from, files) => {
    git("switch", "-q", "-c", name, from);
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    git("add", "-A");
    git("commit", "-q", "-m", name);
  };
  git("init", "-q", "-b", "start");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  git("commit", "-q", "--allow-empty", "-m", "start");
  branch("dev", "start", {
    [OPENAPI]: '{"v":0}\n',
    [`${VERSIONS}/a.py`]: 'revision = "a"\ndown_revision = None\n',
    "src/app.txt": "one\n",
  });
  const check = (...names) =>
    rehearse({ base: "dev", cwd: root, fetch: false, names });
  return { branch, check, git, root };
}
const migration = (rev) => `revision = "${rev}"\ndown_revision = "a"\n`;

test("each branch is tried on top of the ones before it", (t) => {
  const { branch, check, git } = fixture(t);
  branch("one", "dev", { [`${VERSIONS}/b.py`]: migration("b") });
  branch("two", "dev", { [`${VERSIONS}/c.py`]: migration("c") });
  branch("three", "dev", { "src/app.txt": "three\n" });
  branch("four", "dev", { "src/app.txt": "four\n" });
  const before = git("for-each-ref");
  for (const name of ["one", "two", "three", "four"])
    assert.equal(check(name)[0].problem, "", `${name} alone`);

  const rows = check("one", "two", "three", "four");

  assert.equal(rows[0].problem, "");
  assert.match(rows[1].problem, HEADS);
  assert.equal(rows[2].problem, "", "the row that failed is left out");
  assert.match(rows[3].problem, CONFLICT);
  assert.equal(git("for-each-ref"), before, "no branch was made or moved");
});

test("an upper branch lands after the lower one it contains", (t) => {
  const { branch, check, git, root } = fixture(t);
  branch("lower", "dev", { [OPENAPI]: '{"v":1}\n' });
  branch("dev-later", "dev", { "src/other.txt": "x\n" });
  branch("upper", "lower", { "src/upper.txt": "a\nb\n" });
  git("merge", "-q", "--no-edit", "dev-later");

  const rows = rehearse({
    base: "dev-later",
    cwd: root,
    fetch: false,
    names: ["lower", "upper"],
  });

  assert.deepEqual(rows[1].contains, ["lower"]);
  assert.equal(rows[1].lines, 2);
  assert.equal(rows[1].problem, "");
  assert.equal(check("dev")[0].landed, true);
});

test("a stack that land.mjs would send back without need is named", (t) => {
  const { branch, git, root } = fixture(t);
  branch("lower", "dev", { [OPENAPI]: '{"v":1}\n' });
  branch("dev-later", "dev", { "src/other.txt": "x\n" });
  branch("upper", "lower", { [`${VERSIONS}/b.py`]: migration("b") });
  git("merge", "-q", "--no-edit", "dev-later");
  // The lower part lands: dev and the upper branch now have two merge bases.
  git("switch", "-q", "dev-later");
  git("merge", "-q", "--no-ff", "--no-edit", "lower");
  const head = git("rev-parse", "upper");
  const asked = mergeResultProblem({
    base: "dev-later",
    cwd: root,
    fetch: false,
    head,
  });

  const [, row] = rehearse({
    base: "dev-later",
    cwd: root,
    fetch: false,
    names: ["lower", "upper"],
  });

  assert.equal(row.problem, "");
  assert.equal(row.needless, asked !== "");
  assert.match(formatRow({ ...row, needless: true }, "dev-later"), NOTE);
});

test("a generated copy made before dev changed its own is still stale", (t) => {
  const { branch, check } = fixture(t);
  branch("api", "dev", { [OPENAPI]: '{"v":1}\n' });
  branch("table", "dev", { "packages/api-client/src/gen/x.ts": "x\n" });
  const [first, second] = check("api", "table");
  assert.equal(first.problem, "");
  assert.match(second.problem, STALE);
});

test("generated files and lockfiles are not hand-written lines", () => {
  assert.equal(
    handWrittenLines(
      [
        "3\t2\tsrc/a.ts",
        `900\t1\t${OPENAPI}`,
        "50\t50\tpnpm-lock.yaml",
        "-\t-\tlogo.png",
      ].join("\n")
    ),
    5
  );
});

test("arguments", () => {
  assert.deepEqual(parseArgs(["#12", "--base", "x", "--no-fetch"]), {
    base: "x",
    fetch: false,
    names: ["#12"],
  });
  assert.throws(() => parseArgs([]), USAGE);
  assert.throws(() => parseArgs(["1", "--force"]), UNKNOWN);
});
