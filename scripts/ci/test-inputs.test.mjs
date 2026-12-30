import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  closureOf,
  namedFiles,
  outsideReads,
  testInputs,
} from "./test-inputs.mjs";

const inputs = testInputs();

test("every outside file a test names is a Turbo input of its test task", () => {
  const missing = outsideReads()
    .filter(({ dir, file }) => inputs.get(dir) && !inputs.get(dir).has(file))
    .map(
      ({ dir, test: name, file }) =>
        `${name} reads ${file}: add "$TURBO_ROOT$/${file}" to tasks.test.inputs in ${dir}/turbo.json`
    );
  assert.deepEqual([...new Set(missing)], []);
});

// Suites that list a folder first, so no test names these files.
const LISTED = [
  // #4928: fell out of the merge queue on packages/ui, which its own pull
  // request had never run.
  ["packages/ui", "apps/web/hr/wrangler.jsonc"],
  ["packages/ui", "apps/web/hr/body-limit-worker.mjs"],
  ["packages/ui", "apps/web/gmsdash/staging-worker.mjs"],
  ["packages/auth", "apps/web/hr/wrangler.jsonc"],
  ["packages/pwa-kit", "apps/pwa/salesbus/public/_headers"],
  ["apps/web/auth", "apps/web/barrels/build.mjs"],
  ["apps/web/docs", "apps/web/signal/public/_headers"],
];
for (const [dir, file] of LISTED)
  test(`${dir} tests again when ${file} changes`, () => {
    assert.ok(inputs.get(dir).has(file));
  });

test("a package still hashes its own files", () => {
  assert.ok(inputs.get("packages/ui").has("packages/ui/src/lib/utils.ts"));
});

test("pull requests select suites by those inputs", () => {
  const { futureFlags } = JSON.parse(
    readFileSync(new URL("../../turbo.json", import.meta.url), "utf8")
  );
  assert.equal(futureFlags?.affectedUsingTaskInputs, true);
});

test("finds quoted paths from the test, the package or the repository root", () => {
  const root = `${mkdtempSync(join(tmpdir(), "test-inputs-"))}/`;
  const packageDir = join(root, "packages/a");
  mkdirSync(join(packageDir, "src"), { recursive: true });
  mkdirSync(join(root, "infra"));
  for (const file of [
    "infra/one.yml",
    "infra/two.py",
    "infra/three.json",
    "infra/named.md",
  ])
    writeFileSync(join(root, file), "");
  const source = `read("../../../infra/one.yml"); read('../../infra/two.py');
    join(ROOT, "infra/three.json"); read("infra/missing.json"); read("infra");
    // Same table as "infra/named.md".
    /* "infra/named.md" */`;
  const options = { file: join(packageDir, "src/x.test.ts"), packageDir, root };
  assert.deepEqual([...namedFiles(source, options)].sort(), [
    "infra/one.yml",
    "infra/three.json",
    "infra/two.py",
  ]);
});

test("workspace dependencies count as inside, at any depth", () => {
  const dependencies = new Map([
    ["a", new Set(["b"])],
    ["b", new Set(["c"])],
  ]);
  assert.deepEqual([...closureOf("a", { dependencies })], ["a", "b", "c"]);
});
