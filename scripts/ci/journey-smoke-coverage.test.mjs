// Every browser-journey app has at least one `@smoke` journey (#3067, residual from
// the #3554 review). The app list is the JOURNEYS map in select-journeys.mjs: the
// test reads it, so a new app cannot ship a Playwright suite with no smoke journey.
// Until that map is on dev the first test fails, and each app's test fails until it
// has a smoke-tagged spec under its folder.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SMOKE = /["'`]@smoke["'`]/u;
const SPEC = /\.spec\.ts$/u;
const SKIPPED = new Set(["node_modules", "test-results", "playwright-report"]);

const map = await import("./select-journeys.mjs").catch((error) => ({ error }));

async function specsUnder(folder) {
  const found = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (SKIPPED.has(entry.name)) continue;
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push(...(await specsUnder(path)));
    else if (SPEC.test(entry.name)) found.push(path);
  }
  return found;
}

test("the browser journey map is readable and lists apps", () => {
  assert.equal(
    map.error,
    undefined,
    "scripts/ci/select-journeys.mjs has no JOURNEYS map"
  );
  assert.ok(Array.isArray(map.JOURNEYS) && map.JOURNEYS.length > 0);
});

for (const journey of map.JOURNEYS ?? []) {
  test(`${journey.id} has at least one @smoke journey`, async () => {
    const specs = await specsUnder(join(ROOT, journey.path));
    assert.ok(specs.length > 0, `${journey.id}: no spec under ${journey.path}`);
    const tagged = [];
    for (const spec of specs) {
      if (SMOKE.test(await readFile(spec, "utf8"))) tagged.push(spec);
    }
    assert.ok(
      tagged.length > 0,
      `${journey.id}: no @smoke-tagged spec under ${journey.path}`
    );
  });
}
