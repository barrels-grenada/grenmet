// Guards for the build and serve scripts: they must fail loudly on an old Node
// (import.meta.main is missing before 24.2) and the build check must notice a
// Sentry DSN whose report endpoint is missing from out/_headers.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assertNodeRuntime } from "./static-export.mjs";

const LOCAL_IMPORT = /from "\.\/([^"]+)"/gu;
const ENV_CLIENT_KEY = /^ {4}(NEXT_PUBLIC_[A-Z_]+):/gmu;
const DOCKER_ARG = /^ARG (NEXT_PUBLIC_[A-Z_]+)=/gmu;
const WORKFLOW_BUILD_ARG = /^ {12}(NEXT_PUBLIC_[A-Z_]+)=/gmu;
const DOCKER_BUILD_ARG_FOR_DOCS =
  /NEXT_PUBLIC_API_URL=\$\{\{ \(?matrix\.image == 'web-docs'[^}]*&& 'https:\/\/api\.barrels\.gd'/u;
const DOCKER_TURNSTILE_FOR_DOCS =
  /NEXT_PUBLIC_TURNSTILE_SITE_KEY=\$\{\{ \(?matrix\.image == 'web-docs'[^}]*&& vars\.NEXT_PUBLIC_TURNSTILE_SITE_KEY/u;
// Public settings the docs schema reads that CI deliberately does not set: the
// site has analytics off unless a key is configured.
const UNSET_IN_CI = new Set([
  "NEXT_PUBLIC_POSTHOG_KEY",
  "NEXT_PUBLIC_POSTHOG_HOST",
]);

test("Turbo caches the static export: out/** is a build output", () => {
  const build = JSON.parse(read("../turbo.json")).tasks.build;
  assert.ok(build.outputs.includes("out/**"), "out/** must be a build output");
  assert.ok(
    build.env.includes("CF_PAGES_BRANCH"),
    "the API origin depends on it"
  );
});

test("the docs image gets every compiled-in public setting from the workflow", () => {
  const workflow = read("../../../../.github/workflows/build-web-images.yml");
  const docsEnv = [...read("../src/lib/env.ts").matchAll(ENV_CLIENT_KEY)].map(
    ([, key]) => key
  );
  const passed = new Set(
    [...workflow.matchAll(WORKFLOW_BUILD_ARG)].map(([, key]) => key)
  );
  const declared = new Set(
    [...read("../Dockerfile").matchAll(DOCKER_ARG)].map(([, key]) => key)
  );
  for (const key of new Set(docsEnv)) {
    if (UNSET_IN_CI.has(key)) continue;
    assert.ok(
      passed.has(key),
      `build-web-images.yml must pass ${key} as a build arg`
    );
    assert.ok(
      declared.has(key),
      `apps/web/docs/Dockerfile must declare ARG ${key}`
    );
  }
  assert.match(workflow, DOCKER_BUILD_ARG_FOR_DOCS);
  assert.match(workflow, DOCKER_TURNSTILE_FOR_DOCS);
});
const SENTRY_DELETE_MAPS = /deleteSourcemapsAfterUpload: true/u;
const MAP_FILE_CHECK = /endsWith\("\.map"\)/u;
const REQUIRED_VERSION_MESSAGE = /Requires Node\.js 24\.2/u;
const FOUND_OLD_VERSION_MESSAGE = /found 20\.19\.0/u;
const IMPORT_META_MESSAGE = /import\.meta\.main/u;
const read = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const DSN_CHECK =
  /process\.env\.NEXT_PUBLIC_SENTRY_DSN && !REPORT_URI\.test\(headers\)/u;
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

test("the build check fails when a Sentry DSN is set but out/_headers has no report-uri", () => {
  assert.match(read("./verify-static-export.mjs"), DSN_CHECK);
});

test("source maps are deleted after the Sentry upload and the build fails if any ships", () => {
  assert.match(read("../next.config.ts"), SENTRY_DELETE_MAPS);
  assert.match(read("./verify-static-export.mjs"), MAP_FILE_CHECK);
});

test("npm start serves the static export, not next start", () => {
  const scripts = JSON.parse(read("../package.json")).scripts;
  assert.equal(scripts.start, "node scripts/serve-out.mjs --port 3002");
});

test("the container copies every local file that serve-out.mjs imports", () => {
  const dockerfile = read("../Dockerfile");
  const localImports = [...read("./serve-out.mjs").matchAll(LOCAL_IMPORT)];
  assert.ok(localImports.length > 0);
  for (const [, name] of localImports) {
    assert.ok(
      dockerfile.includes(`apps/web/docs/scripts/${name}`),
      `Dockerfile runner must COPY scripts/${name}`
    );
  }
});
