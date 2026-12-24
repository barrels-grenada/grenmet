import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  databaseOf,
  fix,
  formatPlan,
  formatWaiting,
  parseArgs,
  plan,
  waiting,
} from "./migration-order.mjs";

const API = "apps/api/fastapi";
const MAIN = `${API}/alembic/versions`;
const BUS = `${API}/src/transport/migrations/versions`;
const CHANGES_LANDED = /already in dev, and this branch changes it/u;
const REMOVED = /this branch removes .*b1\.py, which dev has; put it back/u;
const KEEP_LOWER = /join lower and keep its copy/u;
const SETTLE = /b1\.py says something else in lower/u;
const TWINS = /two\.py and .*b1\.py are both step b1/u;
const SAME_ID = /different steps with the same id b2/u;
const KEEP_COPY = /also in one with another parent or name; join one/u;
const TWO_HEADS = /branch itself has 2 heads: b1, b2/u;
const NO_PLAIN_LINE = /no plain down_revision line; its parent has to be a/u;
const SAME_FILE = /b1\.py is x here and b1 in what landed/u;
const JOIN_FIRST = /b1 from dev is not here; join dev first/u;
const NEVER_CHANGED = /a\.py differs from dev; a step that landed is never/u;
const ONTO_BEHIND = /lower does not have b1 yet/u;
const JOIN_ONE = /join one first/u;
const HEADS = /2 heads/u;
const FIX_NAMES = /takes no names/u;
const ONTO_ALONE = /--onto belongs to --fix/u;
const UNKNOWN = /Unknown argument/u;
const DAYS = /--days/u;

const step = (rev, down, body = "") =>
  `"""${rev}\n\nRevision ID: ${rev}\nRevises: ${down ?? ""}\n"""\n\nrevision = "${rev}"\ndown_revision = ${down ? `"${down}"` : "None"}\n${body}`;
const main = (rev, down, body) => ({
  [`${MAIN}/${rev}.py`]: step(rev, down, body),
});

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "migration-order-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const write = (files) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    }
  };
  const commit = (name, files) => {
    write(files);
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", name);
  };
  const branch = (name, from, files) => {
    git("switch", "-q", "-c", name, from);
    commit(name, files);
  };
  git("init", "-q", "-b", "dev");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  commit("dev", {
    ...main("a", null),
    [`${BUS}/0001.py`]: step("transport_0001", null),
  });
  const rows = (names, database = "main") =>
    plan({ base: "dev", cwd: root, fetch: false, names }).find(
      ({ dir }) => databaseOf(dir) === database
    ).rows;
  const read = (file) => readFileSync(join(root, file), "utf8");
  return { branch, commit, git, read, root, rows, write };
}
const states = (rows) => rows.map(({ state }) => state);
const moves = (rows) =>
  rows.flatMap(({ changes }) => changes.map(({ rev, to }) => `${rev}>${to}`));

test("only the first new step of a later branch has to move", (t) => {
  const { branch, rows } = fixture(t);
  branch("one", "dev", main("b1", "a"));
  branch("two", "dev", { ...main("c1", "a"), ...main("c2", "c1") });
  assert.deepEqual(states(rows(["one", "two"])), ["OK", "CHANGE"]);
  assert.deepEqual(moves(rows(["one", "two"])), ["c1>b1"]);
  assert.deepEqual(moves(rows(["two", "one"])), ["b1>c2"]);
});

test("each database is its own chain", (t) => {
  const { branch, rows } = fixture(t);
  branch("one", "dev", main("b1", "a"));
  branch("bus", "dev", {
    [`${BUS}/0002.py`]: step("transport_0002", "transport_0001"),
  });
  assert.deepEqual(states(rows(["one", "bus"])), ["OK", "NONE"]);
  assert.deepEqual(states(rows(["one", "bus"], "transport")), ["NONE", "OK"]);
});

test("a branch that contains an earlier one brings only its own steps", (t) => {
  const { branch, rows } = fixture(t);
  branch("lower", "dev", main("b1", "a"));
  branch("upper", "lower", main("b2", "b1"));
  assert.deepEqual(states(rows(["lower", "upper"])), ["OK", "OK"]);
  assert.deepEqual(states(rows(["upper", "lower"])), ["OK", "NONE"]);
});

test("a landed step between two new ones splits them into two changes", (t) => {
  const { branch, rows } = fixture(t);
  branch("whole", "dev", {
    ...main("b1", "a"),
    ...main("b2", "b1"),
    ...main("b3", "b2"),
  });
  branch("middle", "dev", main("b2", "a"));
  const [, whole] = rows(["middle", "whole"]);
  assert.deepEqual(moves([whole]), ["b1>b2", "b3>b1"]);
});

test("a step that landed is never the one to change", (t) => {
  const { branch, rows } = fixture(t);
  branch("edits", "dev", main("a", null, "changed = True\n"));
  const [row] = rows(["edits"]);
  assert.equal(row.state, "STOP");
  assert.match(row.problems[0], CHANGES_LANDED);
});

test("a branch that removes a landed step stops, also when it adds one", (t) => {
  const { branch, commit, git, rows } = fixture(t);
  commit("more", { ...main("b1", "a"), ...main("c1", "b1") });
  branch("cuts", "dev", main("d1", "c1"));
  git("rm", "-q", `${MAIN}/b1.py`);
  git("commit", "-q", "-m", "cut");
  assert.match(rows(["cuts"])[0].problems[0], REMOVED);
});

test("a step of the branch before this one can still move", (t) => {
  const { branch, commit, git, rows } = fixture(t);
  commit("more", main("a2", "a"));
  branch("lower", "dev~1", main("b1", "a"));
  branch("upper", "lower", main("b2", "b1"));
  git("switch", "-q", "lower");
  commit("moves", main("b1", "a2"));
  git("switch", "-q", "upper");
  commit("also", {
    [`${MAIN}/b1.py`]: `${step("b1", "a")}`.replace(
      "Revises: a",
      "Revises: a now"
    ),
  });
  const [, upper] = rows(["lower", "upper"]);
  assert.equal(upper.state, "STOP");
  assert.match(upper.problems[0], SETTLE);
  commit("only the parent", main("b1", "z"));
  const [, moved] = rows(["lower", "upper"]);
  assert.equal(moved.state, "CHANGE");
  assert.match(moved.notes[0], KEEP_LOWER);
});

test("two files with one id stop their own branch only", (t) => {
  const { branch, git, root, rows } = fixture(t);
  branch("both", "dev", {
    ...main("b1", "a"),
    [`${MAIN}/two.py`]: step("b1", "a"),
  });
  branch("fine", "dev", main("c1", "a"));
  const [both, fine] = rows(["both", "fine"]);
  assert.match(both.problems[0], TWINS);
  assert.equal(fine.state, "OK");
  git("update-ref", "refs/remotes/origin/both", "both");
  const [database] = waiting({ base: "dev", cwd: root, fetch: false });
  assert.equal(database.steps.length, 2);
});

test("the docstring keeps what follows the parent", (t) => {
  const { branch, git, read, root } = fixture(t);
  branch("one", "dev", main("b1", "a"));
  const file = `${MAIN}/c1.py`;
  const odd = (down) =>
    `"""c1\n\nRevises: ${down}"""\nrevision = "c1"\ndown_revision = "${down}"\n`;
  branch("two", "dev", { [file]: odd("a") });
  git("merge", "-q", "--no-edit", "one");
  fix({ base: "one", cwd: root, fetch: false });
  assert.equal(read(file), odd("b1"));
});

test("a branch that is only behind is not blamed", (t) => {
  const { branch, commit, git, rows } = fixture(t);
  branch("lower", "dev", main("b1", "a"));
  branch("upper", "lower", main("b2", "b1"));
  git("switch", "-q", "lower");
  commit("lower again", main("b1", "a", "repaired = True\n"));
  assert.deepEqual(states(rows(["lower", "upper"])), ["OK", "OK"]);
});

test("one id for two different steps stops, and the next row goes on", (t) => {
  const { branch, rows } = fixture(t);
  branch("one", "dev", main("b2", "a", "x = 1\n"));
  branch("two", "dev", {
    [`${MAIN}/other.py`]: step("b2", "a", "y = 2\n"),
  });
  branch("three", "dev", main("d1", "a"));
  const found = rows(["one", "two", "three"]);
  assert.deepEqual(states(found), ["OK", "STOP", "CHANGE"]);
  assert.match(found[1].problems[0], SAME_ID);
  assert.deepEqual(moves(found), ["d1>b2"]);
});

test("a copied step whose original moved is named, and does not stop", (t) => {
  const { branch, rows } = fixture(t);
  branch("first", "dev", main("z1", "a"));
  branch("one", "dev", main("b1", "a"));
  branch("copy", "dev", { ...main("b1", "a"), ...main("b2", "b1") });
  const [, , copy] = rows(["first", "one", "copy"]);
  assert.equal(copy.state, "CHANGE");
  assert.match(copy.notes[0], KEEP_COPY);
});

test("shapes that need a person", (t) => {
  const { branch, rows } = fixture(t);
  branch("split", "dev", { ...main("b1", "a"), ...main("b2", "a") });
  assert.match(rows(["split"])[0].problems[0], TWO_HEADS);
  branch("one", "dev", main("b1", "a"));
  branch("name", "dev", { [`${MAIN}/b1.py`]: step("x", "a") });
  assert.match(rows(["one", "name"])[1].problems[0], SAME_FILE);
  branch("odd", "one", {
    [`${MAIN}/c1.py`]: 'revision = "c1"\ndown_revision = (\n    "b1",\n)\n',
  });
  branch("odd-alone", "dev", {
    [`${MAIN}/c1.py`]: 'revision = "c1"\ndown_revision = ("z",)\n',
  });
  assert.equal(rows(["one", "odd"])[1].state, "OK");
  assert.match(rows(["odd-alone"])[0].problems[0], NO_PLAIN_LINE);
});

test("the list names each waiting step once, with every branch that has it", (t) => {
  const { branch, git, root } = fixture(t);
  branch("one", "dev", main("b1", "a"));
  branch("two", "one", main("b2", "b1"));
  for (const name of ["one", "two", "dev"])
    git("update-ref", `refs/remotes/origin/${name}`, name);
  const list = (options) => waiting({ base: "dev", cwd: root, ...options });
  const [database] = list();
  assert.deepEqual(
    database.steps.map(({ branches, rev }) => [rev, branches.length]),
    [
      ["b1", 2],
      ["b2", 1],
    ]
  );
  assert.equal(
    formatWaiting(database),
    [
      "main database, last landed step: a",
      "  on origin/one, origin/two",
      "    b1 after a  (b1.py)",
      "  on origin/two",
      "    b2 after b1  (b2.py)",
    ].join("\n")
  );
  const later = Date.now() + 30 * 86_400_000;
  assert.deepEqual(list({ now: later }), []);
});

test("--fix changes the two parent lines and nothing else", (t) => {
  const { branch, git, read, root, rows } = fixture(t);
  branch("one", "dev", main("b1", "a"));
  const pin = `${API}/tests/test_chain.py`;
  branch("two", "dev", {
    ...main("c1", "a", "x = 'a'\n"),
    ...main("c2", "c1"),
    [pin]: 'assert ("c1", "a")\n',
  });
  const [, row] = rows(["one", "two"]);
  assert.deepEqual(row.changes[0].pinned, [pin]);
  assert.throws(() => fix({ fetch: false, base: "one", cwd: root }), JOIN_ONE);
  git("merge", "-q", "--no-edit", "one");
  const edits = fix({ fetch: false, base: "one", cwd: root });
  assert.deepEqual(
    edits.map(({ pinned, rev, to }) => [rev, to, pinned]),
    [["c1", "b1", [pin]]]
  );
  assert.equal(read(`${MAIN}/c1.py`), step("c1", "b1", "x = 'a'\n"));
  assert.equal(git("status", "--porcelain"), `M ${MAIN}/c1.py`);
  assert.deepEqual(fix({ fetch: false, base: "one", cwd: root }), []);
});

test("--fix refuses before it writes anything", (t) => {
  const { branch, commit, git, root, write } = fixture(t);
  branch("lower", "dev", main("l1", "a"));
  branch("upper", "lower", main("u1", "a"));
  const run = (options) => () =>
    fix({ fetch: false, base: "dev", cwd: root, ...options });
  write(main("a", null, "changed = True\n"));
  assert.throws(run(), NEVER_CHANGED);
  git("checkout", "-q", "--", ".");
  // Two chains on one branch: against dev alone nobody can say which comes first.
  assert.throws(run(), HEADS);
  git("switch", "-q", "dev");
  commit("dev moves", main("b1", "a"));
  git("switch", "-q", "upper");
  assert.throws(run(), JOIN_FIRST);
  git("merge", "-q", "--no-edit", "dev");
  assert.throws(run({ onto: "lower" }), ONTO_BEHIND);
  assert.equal(git("status", "--porcelain"), "");
});

test("--fix --onto follows the branch that lands just before", (t) => {
  const { branch, root } = fixture(t);
  branch("lower", "dev", main("l1", "a"));
  branch("upper", "lower", main("u1", "a"));
  const edits = fix({ fetch: false, base: "dev", cwd: root, onto: "lower" });
  assert.deepEqual(moves([{ changes: edits }]), ["u1>l1"]);
});

test("the plan reads as one line per branch and the line to change", (t) => {
  const { branch, git, root } = fixture(t);
  branch("one", "dev", main("b1", "a"));
  branch("two", "dev", main("c1", "a"));
  const sha = (name) => git("rev-parse", name).slice(0, 9);
  const names = ["one", "two"];
  const [database] = plan({ base: "dev", cwd: root, fetch: false, names });
  assert.equal(
    formatPlan(database),
    [
      "main database, last landed step: a",
      `   1 OK     one (${sha("one")}): 1 new (b1)`,
      `   2 CHANGE two (${sha("two")}): 1 new (c1)`,
      `          ${MAIN}/c1.py`,
      '          down_revision "a" becomes "b1"',
    ].join("\n")
  );
});

test("arguments", () => {
  assert.deepEqual(parseArgs(["4930", "x", "--no-fetch"]).names, ["4930", "x"]);
  assert.equal(parseArgs(["--days", "3"]).days, 3);
  assert.throws(() => parseArgs(["--fix", "x"]), FIX_NAMES);
  assert.throws(() => parseArgs(["--onto", "x"]), ONTO_ALONE);
  assert.throws(() => parseArgs(["--what"]), UNKNOWN);
  assert.throws(() => parseArgs(["--days", "soon"]), DAYS);
});
