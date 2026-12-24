// scripts/product, tested here because `pnpm test:delivery` already runs this folder.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  globSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { lockedLike } from "../product/generate.mjs";
import { createProduct, head, readOptions } from "../product/new-product.mjs";
import { renamed } from "../product/phone-app.mjs";
import { added, blocks } from "../product/registrations.mjs";
import {
  readOptions as readRemoval,
  removeProduct,
} from "../product/remove-product.mjs";
import { UsageError } from "./new-app.mjs";

const API = "apps/api/fastapi";
const PLACEHOLDER = /__[A-Z_]+__/u;
const TEXT = /\.(?:py|md|json|tsx?|mjs|css)$/u;
const TAKEN = /already used by .*hr\/register\.py/u;
const BUILT_ON = /builds on the product's first migration/u;
const UNCOMMITTED = /not committed/u;
const IN_DEV = /REMOVED_PRODUCTS/u;
const NAMED = /trial/iu;
const NO_PLACE = /found no place for/u;
const LEFT_WORD = /still says "van"/u;
const RESERVED_PORT = /^\| (30\d\d) \|.*\| Reserved \(/mu;
const COPIES = /^ {2}apps\/pwa\/.*:$/gmu;
const repo = fileURLToPath(new URL("../../", import.meta.url));

const ARGS = ["trial", "--port", "3099", "--title", "Trial Product"];
const SHARED = [
  "package.json",
  "AGENTS.md",
  "README.md",
  "docs/ports.md",
  "docs/env.md",
  "docs/portfolio/repository-delivery-map.md",
  ".devcontainer/devcontainer.json",
  ".devcontainer/dependency-volumes.txt",
  "scripts/monitoring/contract-checks.json",
  "apps/web/auth/src/components/front-door-apps.tsx",
  `${API}/module-tiers.json`,
  `${API}/tests/auth/test_public_client_email_code_switch.py`,
  ...globSync(
    [
      "apps/web/*/Dockerfile",
      `${API}/src/{domains,main,module_layers}.py`,
      `${API}/src/{auth,organisations,utils}/*.py`,
      `${API}/src/**/register.py`,
      `${API}/alembic/versions/*.py`,
    ],
    { cwd: repo }
  ),
];

/** The files both commands read or edit, without the real repository. */
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "new-product-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  for (const path of new Set(SHARED)) {
    cpSync(join(repo, path), join(root, path));
  }
  for (const folder of ["src", "public/_headers"]) {
    const path = join("apps/pwa/salesbus", folder);
    cpSync(join(repo, path), join(root, path), { recursive: true });
  }
  return root;
}

function contents(root) {
  return new Map(
    globSync("**/*", { cwd: root, exclude: [".git"] })
      .filter((path) => statSync(join(root, path)).isFile())
      .sort()
      .map((path) => [path, readFileSync(join(root, path)).toString("base64")])
  );
}

const plan = (root, extra = []) =>
  readOptions([...ARGS, "--root", root, ...extra]);
const removal = (root, extra = []) =>
  readRemoval(["trial", "--root", root, ...extra]);

function git(root, ...args) {
  const result = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    { cwd: root, encoding: "utf8" }
  );
  assert.equal(result.status, 0, result.stderr);
}

test("creates a product, and taking it out restores every file", (t) => {
  const root = fixture(t);
  const before = contents(root);
  const { created, changed } = createProduct(plan(root));

  assert.ok(created.includes(`${API}/src/trial/register.py`));
  assert.ok(created.includes("apps/pwa/trial/src/lib/session.ts"));
  assert.ok(!created.includes("apps/pwa/trial/src/components/home.tsx"));
  for (const path of created.filter((one) => TEXT.test(one))) {
    const text = readFileSync(join(root, path), "utf8");
    assert.doesNotMatch(text, PLACEHOLDER, path);
  }
  for (const path of changed) {
    assert.match(readFileSync(join(root, path), "utf8"), NAMED, path);
    if (path.endsWith(".json") && !path.includes("devcontainer")) {
      JSON.parse(readFileSync(join(root, path), "utf8"));
    }
  }

  assert.deepEqual(removeProduct(removal(root)), []);
  assert.deepEqual(contents(root), before);
});

test("a name and port the platform already reserves stay after removal", (t) => {
  const root = fixture(t);
  const before = contents(root);
  const ports = readFileSync(join(root, "docs/ports.md"), "utf8");
  const [, port] = RESERVED_PORT.exec(ports);
  const site = "https://docs.barrels.gd";
  createProduct(plan(root, ["--port", port, "--site", site]));
  assert.deepEqual(removeProduct(removal(root)), []);
  assert.deepEqual(contents(root), before);
});

test("two products can be taken out in either order", (t) => {
  const root = fixture(t);
  const before = contents(root);
  createProduct(plan(root));
  const first = contents(root);
  createProduct(
    readOptions(["zebra", "--port", "3098", "--title", "Zebra", "--root", root])
  );
  // Its migration is built on the first product's.
  assert.throws(() => removeProduct(removal(root)), BUILT_ON);
  const zebra = readRemoval(["zebra", "--root", root]);
  assert.deepEqual(removeProduct(zebra), []);
  assert.deepEqual(contents(root), first);
  assert.deepEqual(removeProduct(removal(root)), []);
  assert.deepEqual(contents(root), before);
});

test("the migration follows the last one in the tree", (t) => {
  const root = fixture(t);
  const last = head(root);
  const next = plan(root);
  assert.equal(next.downRevision, last.revision);
  createProduct(next);
  assert.equal(head(root).revision, next.revision);
  assert.ok(next.revision.length <= 32);
});

test("refuses a name that is no plain word, or that something already has", (t) => {
  const root = fixture(t);
  const named = (name) => () =>
    readOptions([name, "--port", "3099", "--title", "x", "--root", root]);
  for (const name of [
    "two-words",
    "ab",
    "import",
    "public",
    "salesbus",
    "hr",
  ]) {
    assert.throws(named(name), UsageError, name);
  }
  // HR's parking permits own the `parking.` keys.
  assert.throws(named("parking"), TAKEN);
});

test("a shared line that was edited since is left alone and named", (t) => {
  const root = fixture(t);
  createProduct(plan(root));
  const path = join(root, API, "src/auth/config.py");
  const edited = readFileSync(path, "utf8").replace(
    "https://trial.barrels.gd",
    "https://trial.example"
  );
  writeFileSync(path, edited);
  assert.deepEqual(removeProduct(removal(root)), [
    `${API}/src/auth/config.py (app-setting)`,
  ]);
  assert.equal(readFileSync(path, "utf8"), edited);
});

test("removal keeps uncommitted work and anything that reached dev", (t) => {
  const root = fixture(t);
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "base");
  git(root, "update-ref", "refs/remotes/origin/dev", "HEAD");
  createProduct(plan(root));
  assert.throws(() => removeProduct(removal(root)), UNCOMMITTED);
  git(root, "add", "-A");
  git(root, "commit", "-qm", "product");
  git(root, "update-ref", "refs/remotes/origin/dev", "HEAD");
  assert.throws(() => removeProduct(removal(root, ["--discard"])), IN_DEV);
  assert.ok(existsSync(join(root, API, "src/trial")));
  git(root, "update-ref", "refs/remotes/origin/dev", "HEAD~1");
  assert.deepEqual(removeProduct(removal(root)), []);
});

test("a missing place stops the command before it writes", (t) => {
  const root = fixture(t);
  const trial = plan(root);
  writeFileSync(join(root, API, "src/domains.py"), "DOMAINS = ()\n");
  const before = contents(root);
  assert.throws(() => createProduct(trial), NO_PLACE);
  assert.deepEqual(contents(root), before);
});

test("every block goes into the file it names", (t) => {
  const root = fixture(t);
  const trial = plan(root);
  const { files, skipped } = added(trial);
  assert.deepEqual(skipped, []);
  for (const { id, path, text } of blocks(trial)) {
    assert.ok(files.get(path).includes(text), id);
  }
});

test("a word of the reference app that was not renamed stops the command", () => {
  const trial = {
    name: "trial",
    title: "Van Hire",
    site: "https://trial.barrels.gd",
  };
  assert.equal(renamed("Salesbus", trial), "Van Hire");
  assert.throws(() => renamed("open the van door", trial), LEFT_WORD);
});

test("the new app is locked to the same packages as the app it copies", () => {
  const lockfile =
    "importers:\n\n  apps/pwa/salesbus:\n    next: 1\n\n  apps/pwa/shop:\n    next: 1\n\npackages:\n";
  const next = lockedLike(lockfile, "apps/pwa/trial", "apps/pwa/salesbus");
  assert.equal(next.match(COPIES).length, 3);
  assert.ok(next.includes("  apps/pwa/trial:\n    next: 1\n\n"));
  assert.equal(lockedLike(next, "apps/pwa/trial", "apps/pwa/salesbus"), next);
});
