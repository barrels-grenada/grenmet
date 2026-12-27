// scripts/product, tested here because `pnpm test:delivery` already runs this folder.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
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
import { generate, lockedLike } from "../product/generate.mjs";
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
const NO_GIT = /git does not work/u;
const EDITED = /Nothing was removed[\s\S]*config\.py \(app-setting\)/u;
const NOT_THERE = /which is not there/u;
const IN_DEV = /REMOVED_PRODUCTS/u;
const NAMED = /trial/iu;
const NO_PLACE = /found no place for/u;
const LEFT_WORD = /still says "van"/u;
const RESERVED_PORT = /^\| (30\d\d) \|.*\| Reserved \(/mu;
const GENERATED_CHOICE =
  /^export type BusinessChoice = TrialMyOrganisation;$/mu;
const IMPORT = /(?:\bfrom|\bimport|\bimport\(|\bmock\()\s*"([^"]+)"/gu;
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
      `${API}/src/{domains,main,model_registry,module_layers}.py`,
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

/** Whether an import of the new app leads to a file, or to a package it lists. */
function isThere(app, path, name, packages) {
  const file = (base) =>
    ["", ".ts", ".tsx", "/index.ts"].some(
      (end) => existsSync(base + end) && statSync(base + end).isFile()
    );
  if (name.startsWith("@/")) return file(join(app, "src", name.slice(2)));
  if (name.startsWith(".")) return file(join(app, path, "..", name));
  if (name.startsWith("node:")) return true;
  const kit = "@barrelsgd/pwa-kit/";
  if (name.startsWith(kit) && !name.endsWith(".css")) {
    return file(join(repo, "packages/pwa-kit/src", name.slice(kit.length)));
  }
  const parts = name.split("/").slice(0, name.startsWith("@") ? 2 : 1);
  return parts.join("/") in packages;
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

  assert.match(
    readFileSync(join(root, "apps/pwa/trial/src/lib/product-api.ts"), "utf8"),
    GENERATED_CHOICE,
    "the type of an answer comes from the API client"
  );

  removeProduct(removal(root));
  assert.deepEqual(contents(root), before);
});

test("every file and package a new app imports is there", (t) => {
  const root = fixture(t);
  createProduct(plan(root));
  const app = join(root, "apps/pwa/trial");
  const { dependencies, devDependencies } = JSON.parse(
    readFileSync(join(app, "package.json"), "utf8")
  );
  const packages = { ...dependencies, ...devDependencies };
  const missing = [];
  let seen = 0;
  for (const path of globSync("**/*.{ts,tsx,mts}", { cwd: app })) {
    const source = readFileSync(join(app, path), "utf8");
    for (const [, name] of source.matchAll(IMPORT)) {
      seen += 1;
      if (!isThere(app, path, name, packages)) {
        missing.push(`${path}: ${name}`);
      }
    }
  }
  assert.ok(seen > 50, `only ${seen} imports read`);
  assert.deepEqual(missing, []);
});

test("a name and port the platform already reserves stay after removal", (t) => {
  const root = fixture(t);
  const before = contents(root);
  const ports = readFileSync(join(root, "docs/ports.md"), "utf8");
  const [, port] = RESERVED_PORT.exec(ports);
  const site = "https://docs.barrels.gd";
  createProduct(plan(root, ["--port", port, "--site", site]));
  removeProduct(removal(root));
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
  removeProduct(zebra);
  assert.deepEqual(contents(root), first);
  removeProduct(removal(root));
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
    "check",
    "flags",
  ]) {
    assert.throws(named(name), UsageError, name);
  }
  for (const extra of [
    ["--site", 'https://x"+print(1)+"y.gd'],
    ["--site", "https://trial.example.com"],
    ["--site", "https://notbarrels.gd"],
    ["--site", "https://salesbus.barrels.gd"],
    ["--title", "Two\nlines"],
    ["--title", "Two\u2028lines"],
    ["--title", "Park */ code() /* x"],
  ]) {
    assert.throws(() => plan(root, extra), UsageError, extra[0]);
  }
  // HR's parking permits own the `parking.` keys.
  assert.throws(named("parking"), TAKEN);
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
  createProduct(plan(root));
  const path = join(root, API, "src/trial/product.json");
  const record = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...record, migration: "../elsewhere" }));
  assert.throws(() => removal(root), NOT_THERE);
});

test("removal keeps uncommitted work and anything that reached dev", (t) => {
  const root = fixture(t);
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "base");
  git(root, "update-ref", "refs/remotes/origin/dev", "HEAD");
  createProduct(plan(root));
  assert.throws(() => removeProduct(removal(root)), UNCOMMITTED);
  // Also when somebody told git to leave new files out of its answers.
  git(root, "config", "status.showUntrackedFiles", "no");
  assert.throws(() => removeProduct(removal(root)), UNCOMMITTED);
  const { migration } = removal(root);
  git(root, "add", "-A");
  git(root, "commit", "-qm", "product");
  git(root, "update-ref", "refs/remotes/origin/dev", "HEAD");
  assert.throws(() => removeProduct(removal(root, ["--discard"])), IN_DEV);
  assert.ok(existsSync(join(root, API, "src/trial")));
  // Merged under another date, and with the folder renamed: still the same revision.
  git(root, "mv", migration, migration.replace("20", "21"));
  git(root, "mv", `${API}/src/trial`, `${API}/src/trial2`);
  git(root, "commit", "-qm", "dated again");
  git(root, "update-ref", "refs/remotes/origin/dev", "HEAD");
  git(root, "reset", "-q", "--hard", "HEAD~1");
  assert.throws(() => removeProduct(removal(root)), IN_DEV);
  git(root, "update-ref", "refs/remotes/origin/dev", "HEAD~1");
  // The migration counts as the product's own work too.
  writeFileSync(
    join(root, migration),
    `${readFileSync(join(root, migration), "utf8")}# more\n`
  );
  assert.throws(() => removeProduct(removal(root)), UNCOMMITTED);
  git(root, "checkout", "--", migration);
  // A settings file git ignores is lost for good as well; what a build made is not.
  writeFileSync(join(root, ".gitignore"), ".env*\nout/\n");
  mkdirSync(join(root, "apps/pwa/trial/out"));
  writeFileSync(join(root, "apps/pwa/trial/out/index.html"), "");
  const settings = join(root, "apps/pwa/trial/.env.local");
  writeFileSync(settings, "A=1\n");
  assert.throws(() => removeProduct(removal(root)), UNCOMMITTED);
  rmSync(settings);
  // Without an answer from git nothing is deleted.
  const gitHead = join(root, ".git/HEAD");
  const pointer = readFileSync(gitHead, "utf8");
  writeFileSync(gitHead, "broken");
  assert.throws(() => removeProduct(removal(root, ["--discard"])), NO_GIT);
  assert.ok(existsSync(join(root, "apps/pwa/trial")));
  writeFileSync(gitHead, pointer);
  removeProduct(removal(root));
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

test("the API client is built after it is generated, for a new app and a removal", async (t) => {
  t.mock.method(console, "log", () => undefined);
  const root = fixture(t);
  const stale = join(root, "packages/api-client/dist/gen/gone.js");
  mkdirSync(join(stale, ".."), { recursive: true });
  writeFileSync(stale, "");
  writeFileSync(
    join(root, "pnpm-lock.yaml"),
    "importers:\n\n  apps/pwa/salesbus:\n    next: 1\n\npackages:\n"
  );
  const commands = async () => {
    const seen = [];
    await generate({ name: "trial", root }, [], (_, command) => {
      seen.push(command.join(" "));
      return Promise.resolve("");
    });
    return seen;
  };
  const afterRemoval = await commands();
  assert.equal(existsSync(stale), false);
  createProduct(plan(root));
  for (const seen of [await commands(), afterRemoval]) {
    const generated = seen.indexOf("pnpm generate:api-client");
    const built = seen.indexOf("pnpm --filter @barrelsgd/api-client run build");
    assert.ok(generated >= 0 && built > generated, seen.join("\n"));
  }
});
