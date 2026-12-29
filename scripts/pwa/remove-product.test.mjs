// scripts/product/remove-product.mjs; see new-product.test.mjs for the other way.
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import test from "node:test";
import { createProduct, head, readOptions } from "../product/new-product.mjs";
import {
  databaseSteps,
  readOptions as readRemoval,
  removeProduct,
} from "../product/remove-product.mjs";
import { registrations } from "./new-app.mjs";
import { API, contents, fixture, git, plan } from "./product-fixture.mjs";

const BUILT_ON = /builds on the product's first migration/u;
const UNCOMMITTED = /not committed/u;
const NO_FETCH = /Could not fetch origin\/dev/u;
const NO_GIT = /git does not work/u;
const EDITED = /Nothing was removed[\s\S]*config\.py \(app-setting\)/u;
const EDITED_LINE = /Nothing was removed[\s\S]*package\.json \(app-line\)/u;
const EDITED_ROW = /Nothing was removed[\s\S]*ports\.md \(port-row\)/u;
const NOT_THERE = /which is not there or not its own/u;
const COMMENTED = /Nothing was removed[\s\S]*apps\.py \(app-return-address\)/u;
const OWN_ADDRESS = "def _trial_redirect_uris";
const STOPS_FIRST =
  /DO \$\$ BEGIN\s+UPDATE [^;]+;\s+IF NOT FOUND THEN RAISE EXCEPTION [^;]+; END IF;\s+DROP SCHEMA [^;]+;\s+END \$\$;$/u;
const IN_DEV = /REMOVED_PRODUCTS/u;
const RESERVED_PORT = /^\| (30\d\d) \|.*\| Reserved \(/mu;

/** Without `--discard`, as it is typed first. */
const careful = (root) => readRemoval(["trial", "--root", root]);
const removal = (root) => ({ ...careful(root), discard: true });

test("taking a product out restores every file", (t) => {
  const root = fixture(t);
  const before = contents(root);
  createProduct(plan(root));
  removeProduct(removal(root));
  assert.deepEqual(contents(root), before);
});

test("a name and port the platform already reserves stay after removal", (t) => {
  const root = fixture(t);
  const before = contents(root);
  const ports = readFileSync(join(root, "docs/ports.md"), "utf8");
  const [, port] = RESERVED_PORT.exec(ports);
  const site = "https://taxi.barrels.gd";
  createProduct(plan(root, ["--port", port, "--site", site]));
  removeProduct(removal(root));
  assert.deepEqual(contents(root), before);
});

test("two products can be taken out in either order", (t) => {
  const root = fixture(t);
  const before = contents(root);
  createProduct(plan(root));
  const first = contents(root);
  git(root, "add", "-A");
  git(root, "commit", "-qm", "the first product");
  createProduct(
    readOptions(["zebra", "--port", "3098", "--title", "Zebra", "--root", root])
  );
  // Its migration is built on the first product's.
  assert.throws(() => removeProduct(removal(root)), BUILT_ON);
  const zebra = readRemoval(["zebra", "--root", root, "--discard"]);
  removeProduct(zebra);
  assert.deepEqual(contents(root), first);
  removeProduct(removal(root));
  assert.deepEqual(contents(root), before);
});

test("a shared line that was edited since stops the removal before it writes", (t) => {
  const root = fixture(t);
  createProduct(plan(root));
  const path = join(root, API, "src/auth/config.py");
  const edited = readFileSync(path, "utf8").replace(
    "https://trial.barrels.gd",
    "https://trial.example"
  );
  writeFileSync(path, edited);
  const before = contents(root);
  assert.throws(() => removeProduct(removal(root)), EDITED);
  assert.deepEqual(contents(root), before);
});

test("a line that was commented out stops the removal before it writes", (t) => {
  const root = fixture(t);
  createProduct(plan(root));
  const path = join(root, API, "src/auth/apps.py");
  const source = readFileSync(path, "utf8");
  writeFileSync(path, source.replace(OWN_ADDRESS, `# ${OWN_ADDRESS}`));
  const before = contents(root);
  assert.throws(() => removeProduct(removal(root)), COMMENTED);
  assert.deepEqual(contents(root), before);
});

test("removal leaves the lines of an app whose name starts the same", (t) => {
  const root = fixture(t);
  const other = { name: "trial-pro", title: "Trial Pro", port: 3098, root };
  for (const [path, source] of registrations(other)) {
    writeFileSync(join(root, path), source);
  }
  git(root, "commit", "-qam", "another app");
  const before = contents(root);
  createProduct(plan(root));
  removeProduct(removal(root));
  assert.deepEqual(contents(root), before);
});

test("a line about the app that the command did not write stops the removal", (t) => {
  const root = fixture(t);
  createProduct(plan(root));
  for (const [path, from, to, refusal] of [
    ["package.json", 'pwa-trial"', 'pwa-trial --ui tui"', EDITED_LINE],
    [
      "docs/ports.md",
      "`apps/pwa/trial`) | Built",
      "`apps/pwa/trial`) | Live",
      EDITED_ROW,
    ],
  ]) {
    const file = join(root, path);
    const source = readFileSync(file, "utf8");
    assert.ok(source.includes(from), path);
    writeFileSync(file, source.replace(from, to));
    const before = contents(root);
    assert.throws(() => removeProduct(removal(root)), refusal);
    assert.deepEqual(contents(root), before);
    writeFileSync(file, source);
  }
});

test("a name added after the product's in the same line does not matter", (t) => {
  const root = fixture(t);
  const before = contents(root);
  createProduct(plan(root));
  for (const [path, from, to] of [
    ["AGENTS.md", ", trial |", ", trial, later |"],
    ["docs/ports.md", ", trial.", ", trial, later."],
  ]) {
    const file = join(root, path);
    const source = readFileSync(file, "utf8");
    assert.ok(source.includes(from), path);
    // The first in AGENTS.md is the row of API modules.
    writeFileSync(file, source.replace(from, to));
  }
  removeProduct(removal(root));
  for (const path of ["AGENTS.md", "docs/ports.md"]) {
    const now = readFileSync(join(root, path), "utf8");
    const old = Buffer.from(before.get(path), "base64").toString();
    assert.equal(now.replace(", later", ""), old, path);
  }
});

test("the record cannot send the removal to another file", (t) => {
  const root = fixture(t);
  // Another module's own migration, complete and correct.
  const other = head(root);
  createProduct(plan(root));
  const path = join(root, API, "src/trial/product.json");
  const record = JSON.parse(readFileSync(path, "utf8"));
  for (const { path: migration, revision } of [
    { path: "../elsewhere", revision: record.revision },
    other,
  ]) {
    writeFileSync(path, JSON.stringify({ ...record, migration, revision }));
    assert.throws(() => removal(root), NOT_THERE);
  }
});

test("removal keeps uncommitted work and anything that reached dev", (t) => {
  const root = fixture(t);
  createProduct(plan(root));
  assert.throws(() => removeProduct(careful(root)), UNCOMMITTED);
  // Also when somebody told git to leave new files out of its answers.
  git(root, "config", "status.showUntrackedFiles", "no");
  assert.throws(() => removeProduct(careful(root)), UNCOMMITTED);
  const { migration } = removal(root);
  git(root, "add", "-A");
  git(root, "commit", "-qm", "product");
  git(root, "update-ref", "refs/heads/dev", "HEAD");
  assert.throws(() => removeProduct(removal(root)), IN_DEV);
  assert.ok(existsSync(join(root, API, "src/trial")));
  // Merged under another date, and with the folder renamed: still the same revision.
  git(root, "mv", migration, migration.replace("20", "21"));
  git(root, "mv", `${API}/src/trial`, `${API}/src/trial2`);
  git(root, "commit", "-qm", "dated again");
  git(root, "update-ref", "refs/heads/dev", "HEAD");
  git(root, "reset", "-q", "--hard", "HEAD~1");
  assert.throws(() => removeProduct(removal(root)), IN_DEV);
  git(root, "update-ref", "refs/heads/dev", "HEAD~1");
  // The migration counts as the product's own work too.
  writeFileSync(
    join(root, migration),
    `${readFileSync(join(root, migration), "utf8")}# more\n`
  );
  assert.throws(() => removeProduct(careful(root)), UNCOMMITTED);
  git(root, "checkout", "--", migration);
  // What a build made can go. Anything else git ignores is lost for good as well.
  writeFileSync(join(root, ".git/info/exclude"), "notes/\n*.sqlite\n");
  for (const folder of [
    "apps/pwa/trial/out",
    "apps/pwa/trial/.next/cache",
    "apps/pwa/trial/node_modules/next",
    `${API}/src/trial/__pycache__`,
  ]) {
    mkdirSync(join(root, folder), { recursive: true });
    writeFileSync(join(root, folder, "made.pyc"), "");
  }
  for (const path of [
    "apps/pwa/trial/.env.local",
    "apps/pwa/trial/notes/plan.md",
    "apps/pwa/trial/__pycache__/notes.pyc",
    "apps/pwa/trial/src/out/kept.ts",
    `${API}/src/trial/local.sqlite`,
  ]) {
    const file = join(root, path);
    const made = mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, "A=1\n");
    assert.throws(() => removeProduct(careful(root)), UNCOMMITTED, path);
    rmSync(made ?? file, { recursive: true });
  }
  // Without an answer from git nothing is deleted.
  const gitHead = join(root, ".git/HEAD");
  const pointer = readFileSync(gitHead, "utf8");
  writeFileSync(gitHead, "broken");
  assert.throws(() => removeProduct(removal(root)), NO_GIT);
  assert.ok(existsSync(join(root, "apps/pwa/trial")));
  writeFileSync(gitHead, pointer);
  // Nor without a fresh look at dev, also when an older one is still there.
  git(root, "config", "remote.origin.url", join(root, "gone"));
  assert.throws(() => removeProduct(removal(root)), NO_FETCH);
  git(root, "config", "--unset", "remote.origin.url");
  assert.throws(() => removeProduct(removal(root)), NO_FETCH);
  git(root, "config", "remote.origin.url", root);
  // Nor in a copy that is no repository at all.
  const away = join(root, "..", `${basename(root)}-git`);
  t.after(() => rmSync(away, { force: true, recursive: true }));
  renameSync(join(root, ".git"), away);
  assert.throws(() => removeProduct(removal(root)), NO_GIT);
  renameSync(away, join(root, ".git"));
  removeProduct(careful(root));
  assert.equal(existsSync(join(root, "apps/pwa/trial")), false);
});

test("a local database goes back to the migration before the product's", (t) => {
  const root = fixture(t);
  const next = plan(root);
  createProduct(next);
  const steps = databaseSteps(careful(root));
  assert.ok(
    steps.includes(`version_num = '${next.downRevision}' WHERE`),
    steps
  );
  assert.ok(steps.includes(`version_num = '${next.revision}';`), steps);
  // At another migration it stops before the drop, in one statement.
  assert.match(steps, STOPS_FIRST);
});
