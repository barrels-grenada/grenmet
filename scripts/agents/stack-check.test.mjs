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
const UNSEEN = /land\.mjs does not see it/u;
const UNCLEAR = /unclear whether generated files are stale/u;
const USAGE = /Usage/u;
const UNKNOWN = /Unknown argument/u;
const JOIN = /^JOIN .*contains lower; nothing is stale, but land\.mjs refuses/u;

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
  branch("lower", "dev", { "src/lower.txt": "a\nb\nc\n" });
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
  assert.equal(rows[1].state, "LANDS");
  assert.equal(check("dev")[0].state, "IN");
});

// lower lands first, so dev-later and upper share two merge bases: dev as it was
// when upper joined it, and lower.
function landedStack(t, { both = false, lower, upper }) {
  const repo = fixture(t);
  const { branch, git, root } = repo;
  branch("lower", "dev", lower);
  // Fixed dates, so that merge-base (one answer) picks dev and not lower.
  process.env.GIT_COMMITTER_DATE = "2040-01-01T00:00:00Z";
  t.after(() => Reflect.deleteProperty(process.env, "GIT_COMMITTER_DATE"));
  branch("dev-later", "dev", { "src/other.txt": "x\n" });
  git("switch", "-q", "-c", "upper", "lower");
  // `both`: the two sides wrote the same line, and the merge was settled by hand.
  const settle = both ? ["-X", "ours"] : [];
  git("merge", "-q", "--no-edit", ...settle, "dev-later");
  for (const [file, text] of Object.entries(upper))
    writeFileSync(join(root, file), text);
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "upper's own");
  git("switch", "-q", "dev-later");
  git(
    "merge",
    "-q",
    "--no-ff",
    "--no-edit",
    ...(both ? ["-X", "theirs"] : []),
    "lower"
  );
  const bases = git("merge-base", "--all", "dev-later", "upper").split("\n");
  assert.equal(bases.length, 2, "the case needs two merge bases");
  const options = { base: "dev-later", cwd: root, fetch: false };
  return {
    ...repo,
    asked: () =>
      mergeResultProblem({ ...options, head: git("rev-parse", "upper") }),
    rows: () => rehearse({ ...options, names: ["lower", "upper"] }),
  };
}

test("a stack that land.mjs sends back without need says JOIN, not LANDS", (t) => {
  const { asked, rows } = landedStack(t, {
    lower: { [OPENAPI]: '{"v":1}\n' },
    upper: { [`${VERSIONS}/b.py`]: migration("b") },
  });
  assert.match(asked(), STALE, "land.mjs refuses this head");
  const [, row] = rows();
  assert.equal(row.state, "JOIN");
  assert.match(formatRow(row, "dev-later"), JOIN);
});

test("a generated file put back to an older copy is a change", (t) => {
  // upper restores the copy from before lower, while dev changes another one: it
  // equals one merge base, so comparing with each base apart would miss it.
  const { branch, root } = landedStack(t, {
    lower: { [OPENAPI]: '{"v":1}\n' },
    upper: { [OPENAPI]: '{"v":0}\n' },
  });
  branch("more", "dev-later", { "docs/api/routes.md": "routes\n" });
  const [row] = rehearse({
    base: "more",
    cwd: root,
    fetch: false,
    names: ["upper"],
  });
  assert.equal(row.state, "REPAIR");
  assert.match(row.problem, UNSEEN);
});

test("merge bases that conflict with each other do not hide a stale copy", (t) => {
  const { branch, root } = landedStack(t, {
    both: true,
    lower: { [OPENAPI]: '{"v":1}\n', "src/other.txt": "lower\n" },
    upper: { [OPENAPI]: '{"v":0}\n' },
  });
  branch("more", "dev-later", { "docs/api/routes.md": "routes\n" });
  const [row] = rehearse({
    base: "more",
    cwd: root,
    fetch: false,
    names: ["upper"],
  });
  assert.equal(row.state, "REPAIR");
  assert.match(row.problem, UNCLEAR);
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
