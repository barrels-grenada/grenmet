// Guards for the build and serve scripts: they must fail loudly on an old Node
// (import.meta.main is missing before 24.2) and the build check must notice a
// Sentry DSN whose report endpoint is missing from out/_headers.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assertNodeRuntime } from "./static-export.mjs";

test("Turbo caches the static export: out/** is a build output", () => {
  const build = JSON.parse(read("../turbo.json")).tasks.build;
  assert.ok(build.outputs.includes("out/**"), "out/** must be a build output");
  assert.ok(
    build.env.includes("CF_PAGES_BRANCH"),
    "the API origin depends on it"
  );
});

const SENTRY_DELETE_MAPS = /deleteSourcemapsAfterUpload: true/u;
const MAP_FILE_CHECK = /endsWith\("\.map"\)/u;
const REQUIRED_VERSION_MESSAGE = /Requires Node\.js 24\.2/u;
const FOUND_OLD_VERSION_MESSAGE = /found 20\.19\.0/u;
const IMPORT_META_MESSAGE = /import\.meta\.main/u;
const read = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const REPORT_CHECK = /if \(REPORT_ADDRESS\.test\(headers\)\)/u;
const NODE_GUARD =
  /assertNodeRuntime\(process\.versions\.node, typeof import\.meta\.main === "boolean"\)/u;

test("Node 24.2 or later with import.meta.main passes", () => {
  assert.doesNotThrow(() => assertNodeRuntime("24.2.0", true));
  assert.doesNotThrow(() => assertNodeRuntime("24.21.0", true));
});

test("an older Node major fails loudly, naming the required version", () => {
  assert.throws(
    () => assertNodeRuntime("22.12.0", true),
    REQUIRED_VERSION_MESSAGE
  );
  assert.throws(
    () => assertNodeRuntime("20.19.0", true),
    FOUND_OLD_VERSION_MESSAGE
  );
});

test("Node 24.0 and 24.1 (no import.meta.main) fail loudly too", () => {
  assert.throws(() => assertNodeRuntime("24.0.0", false), IMPORT_META_MESSAGE);
});

test("the build and serve scripts call the Node guard before doing any work", () => {
  for (const script of ["./pages-headers.mjs", "./serve-out.mjs"]) {
    assert.match(read(script), NODE_GUARD, script);
  }
});

test("the build check fails when out/_headers names a report address", () => {
  assert.match(read("./verify-static-export.mjs"), REPORT_CHECK);
});

test("source maps are deleted after the Sentry upload and the build fails if any ships", () => {
  assert.match(read("../next.config.ts"), SENTRY_DELETE_MAPS);
  assert.match(read("./verify-static-export.mjs"), MAP_FILE_CHECK);
});

test("npm start serves the static export, not next start", () => {
  const scripts = JSON.parse(read("../package.json")).scripts;
  assert.equal(scripts.start, "node scripts/serve-out.mjs --port 3002");
});
