import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { restoreHiddenTests } from "./benchmark.mjs";
import {
  candidates,
  compare,
  formatRows,
  loadReplay,
  summarise,
} from "./replay-eval.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const tasks = loadReplay();
const ID = /^rp-\d{2}$/u;
const BEFORE_ROW = /before \| 2 \| 2 \| 50% \(1\/2\)/u;
const SYMLINK = /symlink/u;
const HARDLINK = /hard link/u;
const MISSING = /missing/u;
const PRODUCT_FILE = /^(?:apps|packages)\/.+(?:\.test\.tsx?|\.py)$/u;
const UNSAFE = /Unsafe hidden test path/u;

const git = (...args) =>
  spawnSync("git", args, { cwd: root, encoding: "utf8" });
// Shallow clones (CI) lack the history the specs point at, so skip those checks.
const hasHistory =
  git("rev-parse", "--is-shallow-repository").stdout.trim() === "false";
const exists = (sha) => git("cat-file", "-e", `${sha}^{commit}`).status === 0;

test("the replay set has uniquely numbered tasks of merged issues", () => {
  assert.ok(tasks.length >= 1);
  assert.equal(new Set(tasks.map((task) => task.id)).size, tasks.length);
  tasks.forEach((task, index) => {
    assert.match(task.id, ID);
    assert.equal(task.id, `rp-${String(index + 1).padStart(2, "0")}`);
    assert.equal(task.source, "replay");
    assert.ok(Number.isInteger(task.issue) && Number.isInteger(task.pr));
    assert.ok(task.prompt.length > 80, `${task.id} needs the issue text`);
    assert.ok(task.hidden_tests.length > 0, `${task.id} has hidden tests`);
    assert.equal(task.grading?.restore_hidden_tests, true);
    assert.ok(task.grading.checks.length > 0);
  });
});

test("no prompt shows the solution, its commit or its tests", () => {
  for (const task of tasks) {
    assert.ok(!task.prompt.includes(task.solution), task.id);
    assert.ok(!task.prompt.includes(task.solution_subject), task.id);
    for (const path of task.hidden_tests)
      assert.ok(
        !(task.prompt.includes(`${path}\n`) || task.prompt.includes("hidden")),
        `${task.id} names ${path}`
      );
  }
});

test("each task's commits exist and its hidden tests are in the solution", {
  skip: !hasHistory,
}, () => {
  for (const task of tasks) {
    assert.ok(exists(task.base), `${task.id} base`);
    assert.ok(exists(task.solution), `${task.id} solution`);
    for (const path of task.hidden_tests)
      assert.equal(
        git("cat-file", "-e", `${task.solution}:${path}`).status,
        0,
        `${task.id} ${path}`
      );
    for (const check of task.grading.checks)
      for (const path of task.hidden_tests)
        assert.ok(
          check.run.includes(path),
          `${task.id} runs ${path} in "${check.name}"`
        );
  }
});

test("hidden tests are read from the solution commit and paths stay inside the clone", {
  skip: !hasHistory || tasks.length === 0,
}, () => {
  const dir = mkdtempSync(join(tmpdir(), "replay-"));
  try {
    const [task] = tasks;
    restoreHiddenTests({ dir, repo: root, task });
    const [path] = task.hidden_tests;
    assert.equal(
      readFileSync(join(dir, path), "utf8").trim(),
      git("show", `${task.solution}:${path}`).stdout.trim()
    );
    for (const bad of ["../escape.test.mjs", "/etc/passwd"])
      assert.throws(
        () =>
          restoreHiddenTests({
            dir,
            repo: root,
            task: { ...task, hidden_tests: [bad] },
          }),
        UNSAFE
      );
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("candidates are merged pull requests with node tests, never ones already in the set", {
  skip: !hasHistory,
}, () => {
  const ref =
    git("rev-parse", "--verify", "--quiet", "origin/dev").status === 0
      ? "origin/dev"
      : "HEAD";
  const found = candidates({ limit: 3, ref });
  for (const candidate of found) {
    assert.ok(
      candidate.hidden_tests.every((file) => file.endsWith(".test.mjs"))
    );
    assert.ok(Number.isInteger(candidate.pr));
  }
  const again = candidates({
    known: found.map((c) => ({ solution: c.solution })),
    limit: 3,
    ref,
  });
  for (const candidate of again)
    assert.ok(!found.some((c) => c.solution === candidate.solution));
});

test("with product, candidates are pull requests with API or web tests", {
  skip: !hasHistory,
}, () => {
  const ref =
    git("rev-parse", "--verify", "--quiet", "origin/dev").status === 0
      ? "origin/dev"
      : "HEAD";
  const found = candidates({ limit: 3, product: true, ref });
  assert.equal(found.length, 3);
  for (const { hidden_tests } of found)
    assert.ok(hidden_tests.every((file) => PRODUCT_FILE.test(file)));
  const [first] = found;
  const again = candidates({
    known: [{ pr: first.pr, solution: "0000000" }],
    limit: 3,
    product: true,
    ref,
  });
  assert.ok(again.every((candidate) => candidate.pr !== first.pr));
});

test("the set grades product work, not only the factory's own scripts", () => {
  const product = tasks.filter((task) =>
    task.hidden_tests.every((file) => PRODUCT_FILE.test(file))
  );
  assert.ok(product.length >= 4);
  for (const task of product)
    for (const check of task.grading.checks)
      assert.ok(["api", "node"].includes(check.needs), `${task.id} needs`);
});

const record = (task, verify, minutes) => ({
  kind: "run",
  task,
  verify,
  wall_minutes: minutes,
});
const run = (label, input, output) => ({
  details: { label, outputTokens: output, totalInputTokens: input },
});

test("the report gives pass rate, tokens and minutes per label, replay tasks only", () => {
  const data = {
    records: [
      record("rp-01", "pass", 10),
      record("rp-02", "fail", 20),
      record("bm-07", "pass", 99),
      record("rp-01", "pass", 8),
      record("rp-02", "pass", 12),
    ],
    runs: [
      run("before", 1000, 100),
      run("before", 2000, 200),
      run("before", 9999, 999),
      run("after", 900, 90),
      run("after", 1500, 150),
    ],
  };
  const rows = summarise(data);
  assert.deepEqual(
    rows.map((row) => [
      row.label,
      row.runs,
      row.passRate,
      row.tokens,
      row.minutes,
    ]),
    [
      ["before", 2, 50, 3300, 30],
      ["after", 2, 100, 2640, 20],
    ]
  );
  const result = compare(rows, "before", "after");
  assert.deepEqual(result.delta, { minutes: -10, passRate: 50, tokens: -660 });
  assert.equal(result.comparable, true);
  assert.match(formatRows(rows), BEFORE_ROW);
  assert.throws(() => compare(rows, "before", "missing"), MISSING);
});

test("a symlink planted in the clone cannot redirect a hidden test", {
  skip: !hasHistory || tasks.length === 0,
}, () => {
  const [task] = tasks;
  const [path] = task.hidden_tests;
  const outside = mkdtempSync(join(tmpdir(), "replay-outside-"));
  try {
    for (const plant of ["folder", "file"]) {
      const dir = mkdtempSync(join(tmpdir(), "replay-clone-"));
      try {
        const parts = path.split("/");
        if (plant === "folder") {
          symlinkSync(outside, join(dir, parts[0]));
        } else {
          mkdirSync(join(dir, ...parts.slice(0, -1)), { recursive: true });
          writeFileSync(join(outside, "target"), "keep");
          symlinkSync(join(outside, "target"), join(dir, path));
        }
        assert.throws(
          () => restoreHiddenTests({ dir, repo: root, task }),
          SYMLINK
        );
        assert.equal(git("status", "--short").stdout.includes(outside), false);
      } finally {
        rmSync(dir, { force: true, recursive: true });
      }
    }
    assert.equal(readFileSync(join(outside, "target"), "utf8"), "keep");
    assert.equal(git("ls-files", "--others", outside).stdout.trim(), "");
  } finally {
    rmSync(outside, { force: true, recursive: true });
  }
});

test("a hard link planted in the clone cannot write through to another file", {
  skip: !hasHistory || tasks.length === 0,
}, () => {
  const [task] = tasks;
  const [path] = task.hidden_tests;
  const outside = mkdtempSync(join(tmpdir(), "replay-outside-"));
  const dir = mkdtempSync(join(tmpdir(), "replay-clone-"));
  try {
    writeFileSync(join(outside, "target"), "keep");
    mkdirSync(join(dir, ...path.split("/").slice(0, -1)), { recursive: true });
    linkSync(join(outside, "target"), join(dir, path));
    assert.throws(
      () => restoreHiddenTests({ dir, repo: root, task }),
      HARDLINK
    );
    assert.equal(readFileSync(join(outside, "target"), "utf8"), "keep");
  } finally {
    rmSync(dir, { force: true, recursive: true });
    rmSync(outside, { force: true, recursive: true });
  }
});
