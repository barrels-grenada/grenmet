// scripts/product, tested here because `pnpm test:delivery` already runs this folder.
import assert from "node:assert/strict";
import {
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { generate, lockedLike } from "../product/generate.mjs";
import {
  createProduct,
  head,
  readOptions,
  undoSteps,
} from "../product/new-product.mjs";
import { renamed } from "../product/phone-app.mjs";
import { added, blocks } from "../product/registrations.mjs";
import { UsageError } from "./new-app.mjs";
import { API, contents, fixture, git, plan, repo } from "./product-fixture.mjs";

const PLACEHOLDER = /__[A-Z_]+__/u;
const TEXT = /\.(?:py|md|json|tsx?|mjs|css)$/u;
const TAKEN = /already used by .*hr\/register\.py/u;
const TAKEN_ADDRESS = /barrels\.gd is taken/u;
const IGNORED = /Git ignores folders/u;
const NAMED = /trial/iu;
const NO_PLACE = /found no place for/u;
const OFFLINE = /<OfflineShell app="trial" enabled/u;
const LEFT_WORD = /still says "car park"/u;
const GENERATED_CHOICE =
  /^export type BusinessChoice = TrialMyOrganisation;$/mu;
const IMPORT = /(?:\bfrom|\bimport|\bimport\(|\bmock\()\s*"([^"]+)"/gu;
const COPIES = /^ {2}apps\/pwa\/.*:$/gmu;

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

test("writes the product and its line in every shared file", (t) => {
  const root = fixture(t);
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
    ["--scanner"],
    ["--title", "Two | columns"],
    ["--title", "Two\nlines"],
    ["--title", "Two\u2028lines"],
    ["--title", "Park */ code() /* x"],
  ]) {
    assert.throws(() => plan(root, extra), UsageError, extra[0]);
  }
  // An address that is live already, or a host name that is kept.
  for (const host of ["docs", "events", "salesbus", "bookings", "account"]) {
    const site = `https://${host}.barrels.gd`;
    assert.throws(() => plan(root, ["--site", site]), TAKEN_ADDRESS, host);
  }
  // A name kept for a product that is not built yet is free for that product.
  assert.equal(
    plan(root, ["--site", "https://taxi.barrels.gd"]).site,
    "https://taxi.barrels.gd"
  );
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

test("stops when something is not committed, and writes nothing", (t) => {
  for (const path of ["AGENTS.md", "notes/mine.txt"]) {
    const root = fixture(t);
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), "my own work");
    const before = contents(root);
    assert.throws(
      () => plan(root),
      (error) => error instanceof UsageError && error.message.includes(path)
    );
    assert.deepEqual(contents(root), before);
  }
});

test("the git lines it prints put everything away again", (t) => {
  const root = fixture(t);
  const before = contents(root);
  const trial = plan(root);
  createProduct(trial);
  // What working on it leaves behind; the app's own .gitignore names the last one.
  for (const path of [
    "apps/pwa/trial/node_modules/next/index.js",
    "apps/pwa/trial/next-env.d.ts",
    `${API}/src/trial/__pycache__/a.pyc`,
  ]) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), "");
  }
  const lines = undoSteps(trial).split("\n");
  assert.equal(lines.pop().trim(), "node scripts/product/generate.mjs");
  for (const line of lines) git(root, ...line.trim().split(" ").slice(1));
  assert.deepEqual(contents(root), before);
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

test("the new app opens without internet", (t) => {
  const root = fixture(t);
  createProduct(plan(root));
  const app = join(root, "apps/pwa/trial");
  assert.equal(
    readFileSync(join(app, "public/sw.js"), "utf8"),
    readFileSync(join(repo, "packages/pwa-kit/scripts/shell-worker.js"), "utf8")
  );
  assert.match(readFileSync(join(app, "src/app/layout.tsx"), "utf8"), OFFLINE);
});

test("a word of the reference app that was not renamed stops the command", () => {
  const trial = {
    name: "trial",
    title: "Park Hire",
    short: "Park",
    site: "https://trial.barrels.gd",
  };
  assert.equal(renamed("Barrels Parking", trial), "Park Hire");
  assert.equal(renamed('app="Parking"', trial), 'app="Park"');
  assert.throws(() => renamed("open the car park", trial), LEFT_WORD);
});

test("the new app is locked to the same packages as the app it copies", () => {
  const lockfile =
    "importers:\n\n  apps/pwa/salesbus:\n    next: 1\n\n  apps/pwa/shop:\n    next: 1\n\npackages:\n";
  const next = lockedLike(lockfile, "apps/pwa/trial", "apps/pwa/salesbus");
  assert.equal(next.match(COPIES).length, 3);
  assert.ok(next.includes("  apps/pwa/trial:\n    next: 1\n\n"));
  assert.equal(lockedLike(next, "apps/pwa/trial", "apps/pwa/salesbus"), next);
});

test("the API client is built after it is generated", async (t) => {
  t.mock.method(console, "log", () => undefined);
  const root = fixture(t);
  const trial = plan(root);
  const stale = join(root, "packages/api-client/dist/gen/gone.js");
  mkdirSync(join(stale, ".."), { recursive: true });
  writeFileSync(stale, "");
  writeFileSync(
    join(root, "pnpm-lock.yaml"),
    "importers:\n\n  apps/pwa/carpark:\n    next: 1\n\npackages:\n"
  );
  const commands = async () => {
    const seen = [];
    await generate({ name: "trial", root }, [], (_, command) => {
      seen.push(command.join(" "));
      return Promise.resolve("");
    });
    return seen;
  };
  const withoutApp = await commands();
  assert.equal(existsSync(stale), false);
  createProduct(trial);
  for (const seen of [await commands(), withoutApp]) {
    const generated = seen.indexOf("pnpm generate:api-client");
    const built = seen.indexOf("pnpm --filter @barrelsgd/api-client run build");
    assert.ok(generated >= 0 && built > generated, seen.join("\n"));
  }
});
