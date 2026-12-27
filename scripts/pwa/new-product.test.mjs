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
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { generate, lockedLike } from "../product/generate.mjs";
import { createProduct, head, readOptions } from "../product/new-product.mjs";
import { renamed } from "../product/phone-app.mjs";
import { added, blocks } from "../product/registrations.mjs";
import {
  databaseSteps,
  readOptions as readRemoval,
  removeProduct,
} from "../product/remove-product.mjs";
import { registrations, UsageError } from "./new-app.mjs";

const API = "apps/api/fastapi";
const PLACEHOLDER = /__[A-Z_]+__/u;
const TEXT = /\.(?:py|md|json|tsx?|mjs|css)$/u;
const TAKEN = /already used by .*hr\/register\.py/u;
const BUILT_ON = /builds on the product's first migration/u;
const UNCOMMITTED = /not committed/u;
const NO_FETCH = /Could not fetch origin\/dev/u;
const NO_GIT = /git does not work/u;
const EDITED = /Nothing was removed[\s\S]*config\.py \(app-setting\)/u;
const EDITED_LINE = /Nothing was removed[\s\S]*package\.json \(app-line\)/u;
const EDITED_ROW = /Nothing was removed[\s\S]*ports\.md \(port-row\)/u;
const OTHER_APP = /belongs to another app/u;
const IGNORED = /Git ignores folders/u;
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
  ".gitignore",
  "infra/docker/docker-compose.deploy.yml",
  "infra/docker/production.env",
  "infra/docker/staging.env",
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

/** The files both commands read or edit, as a repository of their own. */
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
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "base");
  // Its own origin, so that the removal can fetch dev.
  git(root, "remote", "add", "origin", root);
  git(root, "update-ref", "refs/heads/dev", "HEAD");
  return root;
}

function contents(root) {
  return new Map(
    // `**` leaves out folders whose name starts with a dot.
    globSync(["**/*", ".devcontainer/*"], { cwd: root, exclude: [".git"] })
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
/** Without `--discard`, as it is typed first. */
const careful = (root) => readRemoval(["trial", "--root", root]);
const removal = (root) => ({ ...careful(root), discard: true });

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
  const site = "https://park.barrels.gd";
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
  const zebra = readRemoval(["zebra", "--root", root, "--discard"]);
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
  // A local database goes back to the same one.
  const steps = databaseSteps(careful(root));
  assert.ok(steps.includes(`version_num = '${last.revision}' WHERE`), steps);
  assert.ok(steps.includes(`version_num = '${next.revision}';`), steps);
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
    ["--scanner"],
    ["--title", "Two | columns"],
    ["--title", "Two\nlines"],
    ["--title", "Two\u2028lines"],
    ["--title", "Park */ code() /* x"],
  ]) {
    assert.throws(() => plan(root, extra), UsageError, extra[0]);
  }
  // An address that is live already, in the settings of the server or of a sign-in app.
  for (const host of ["docs", "events", "salesbus"]) {
    const site = `https://${host}.barrels.gd`;
    assert.throws(() => plan(root, ["--site", site]), OTHER_APP, host);
  }
  // Part of a longer address is another address.
  assert.equal(
    plan(root, ["--site", "https://keeper.barrels.gd"]).site,
    "https://keeper.barrels.gd"
  );
  for (const name of ["build", "out", "coverage"]) {
    assert.throws(named(name), IGNORED, name);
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

test("removal leaves the lines of an app whose name starts the same", (t) => {
  const root = fixture(t);
  const other = { name: "trial-pro", title: "Trial Pro", port: 3098, root };
  for (const [path, source] of registrations(other)) {
    writeFileSync(join(root, path), source);
  }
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
  createProduct(plan(root));
  const path = join(root, API, "src/trial/product.json");
  const record = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...record, migration: "../elsewhere" }));
  assert.throws(() => removal(root), NOT_THERE);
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
