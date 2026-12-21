import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { usesSignedInFixture } from "./journey-policy.ts";

// Signed-in journeys may show admin page content. A failed test can leave a
// page snapshot (error-context.md) next to its results, and the workflow
// uploads results to a public repository (#3535). Two layers: the switch that
// stops the snapshot, and an output directory no upload step reads.

const config = readFileSync(
  new URL("playwright.config.ts", import.meta.url),
  "utf8"
);
const workflow = readFileSync(
  new URL("../../.github/workflows/staging-smoke.yml", import.meta.url),
  "utf8"
);

const SIGNED_IN_PROJECT = /name: "signed-in",[\s\S]*?testMatch: signedInSpecs/u;
const NO_COPY_PROMPT = /PLAYWRIGHT_NO_COPY_PROMPT: "1"/u;
const OUTPUT_DIR = /const SIGNED_IN_OUTPUT_DIR = "([^"]+)"/u;
const UPLOAD_PATH =
  /uses: actions\/upload-artifact@[^\n]*\n(?:[^\n]*\n)*?\s+path: \|?\s*\n?((?:\s+[^\n]+\n?)+)/gu;

function uploadedPaths() {
  const paths = [];
  for (const match of workflow.matchAll(UPLOAD_PATH)) {
    paths.push(
      ...match[1]
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("retention-days"))
    );
  }
  return paths;
}

test("the signed-in project writes to its own output directory", () => {
  const dir = OUTPUT_DIR.exec(config)?.[1];
  assert.ok(dir, "SIGNED_IN_OUTPUT_DIR is declared");
  const project = SIGNED_IN_PROJECT.exec(config)?.[0];
  assert.ok(project?.includes("outputDir: SIGNED_IN_OUTPUT_DIR"));
});

test("no upload step reads the signed-in output directory", () => {
  const dir = OUTPUT_DIR.exec(config)?.[1] ?? "";
  const paths = uploadedPaths();
  assert.ok(paths.length > 0, "the workflow uploads something");
  for (const path of paths) {
    assert.ok(
      !(path.includes(dir) || path.includes("playwright-report")) &&
        path !== "." &&
        !path.startsWith("test-results-"),
      `upload path ${path} must not include ${dir}`
    );
  }
  assert.ok(!dir.startsWith("test-results/"), "not inside an uploaded dir");
});

test("the journeys run with Playwright's page snapshot off", () => {
  assert.match(workflow, NO_COPY_PROMPT);
});

// A failed assertion prints the page text or field value it compared. In a
// signed-in spec that is staging people or audit data in a public log.
const VALUE_MATCHERS =
  /\b(?:toHaveText|toContainText|toHaveValue|innerText)\b/u;

test("signed-in specs never assert on page text or field values", () => {
  const dir = new URL(".", import.meta.url);
  const offenders = readdirSync(dir)
    .filter((name) => name.endsWith(".spec.ts"))
    .filter((name) => {
      const source = readFileSync(new URL(name, dir), "utf8");
      return usesSignedInFixture(source) && VALUE_MATCHERS.test(source);
    });
  assert.deepEqual(offenders, []);
});
