import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { unsafeAssertions, usesSignedInFixture } from "./journey-policy.ts";
import { formatError, formatResult } from "./safe-list-reporter.ts";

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

const LIST_REPORTER = /\["list"\]/u;
const SAFE_REPORTER = /\["\.\/safe-list-reporter\.ts"\]/u;
const FIXED_LINE = /the page is not at the address/u;
const WITHHELD = /details withheld/u;
const PAGE_CONTENT = /jane|Jane|Received|Expected|> 12/u;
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

// A failed assertion prints what it compared. In a signed-in spec that can be
// staff names or emails in a public log (#4537 review). So this is an
// allowlist: a signed-in spec may only use matchers that compare a locator the
// spec wrote, a count or a boolean (SAFE_MATCHERS), and expect.soft is out.
const dir = new URL(".", import.meta.url);

function signedInSpecs() {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".spec.ts"))
    .filter((name) =>
      usesSignedInFixture(readFileSync(new URL(name, dir), "utf8"))
    );
}

// The sign-in helpers every signed-in spec calls live in shared modules.
function functionSource(source, name) {
  const start = source.search(
    new RegExp(`(?:export )?(?:async )?function ${name}\\(`, "u")
  );
  assert.notEqual(start, -1, `${name} exists`);
  return source.slice(start, source.indexOf("\n}\n", start));
}

test("signed-in specs assert only with matchers that cannot print page content", () => {
  const specs = signedInSpecs();
  assert.ok(specs.length > 0, "there are signed-in specs");
  const offenders = Object.fromEntries(
    specs
      .map((name) => [
        name,
        unsafeAssertions(readFileSync(new URL(name, dir), "utf8")),
      ])
      .filter(([, found]) => found.length > 0)
  );
  assert.deepEqual(offenders, {});
});

test("the shared sign-in helpers assert only with safe matchers", () => {
  const staging = readFileSync(new URL("staging.ts", dir), "utf8");
  const helpers = [
    "openPasswordSignIn",
    "expectFieldHolds",
    "signInWithPassword",
    "answerAgreeScreen",
    "enterAuthenticatorCode",
    "signInThroughApp",
  ].map((name) => functionSource(staging, name));
  helpers.push(
    readFileSync(new URL("admin.ts", dir), "utf8"),
    readFileSync(new URL("signed-in-safe.ts", dir), "utf8")
  );
  assert.deepEqual(helpers.flatMap(unsafeAssertions), []);
});

test("the allowlist matcher flags what prints page content", () => {
  const bad = [
    'await expect(page.getByRole("main")).toHaveText(/x/)',
    "await expect(page).toHaveURL(/x/)",
    "expect(errors).toEqual([])",
    'expect(await row.textContent()).toBe("Jane")',
    "expect(email).toBe(account.email)",
    "expect(list).toHaveLength(1)",
    "expect(name).toBeTruthy()",
    "expect(value).toMatch(/x/)",
    "await expect(page).toHaveTitle(/x/)",
    'await expect(cell).toHaveAttribute("title", "x")',
    "expect.soft(count).toBe(1)",
  ];
  for (const source of bad) {
    assert.notDeepEqual(unsafeAssertions(source), [], source);
  }
});

test("the allowlist matcher passes counts, visibility and booleans", () => {
  const good = [
    'await expect(page.getByRole("main")).toBeVisible()',
    "await expect(page.getByText(ERROR)).toHaveCount(0)",
    "expect(response?.status(), path).toBeLessThan(400)",
    "expect(cookies.some((c) => c.ok)).toBe(\n  true\n)",
    'expect(errors.length, "msg").toBe(0)',
    "await expect.poll(() => onAuth(page)).toBe(true)",
    "const label = value.toString().toUpperCase()",
  ];
  for (const source of good) {
    assert.deepEqual(unsafeAssertions(source), [], source);
  }
});

// Playwright's `list` reporter prints every failure's full message, call log
// and code frame, and the reporter list is shared by all projects. The staging
// config uses the project-aware reporter instead.
test("the staging config does not use the built-in list reporter", () => {
  assert.doesNotMatch(config, LIST_REPORTER);
  assert.match(config, SAFE_REPORTER);
});

test("a signed-in failure prints one fixed line and no page content", () => {
  const error = {
    message:
      "Error: the page is not at the address\n\nExpected: /admin\nReceived: /people/jane.doe@gaa.gd\n\n  > 12 | await page.getByText('Jane Doe')",
  };
  const out = formatResult({
    errors: [error],
    project: "signed-in",
    retry: 1,
    status: "failed",
    title: "Admin console, people > an admin opens the people list",
  });
  assert.match(out, FIXED_LINE);
  assert.match(out, WITHHELD);
  assert.doesNotMatch(out, PAGE_CONTENT);
});

test("other projects keep the full failure message", () => {
  const error = { message: "Expected: a\nReceived: b" };
  assert.equal(formatError(error, false), error.message);
});

test("the withheld line is capped and strips colour codes", () => {
  const long = `\u001b[31m${"x".repeat(500)}\u001b[39m`;
  const line = formatError({ message: long }, true).split("\n")[0];
  assert.equal(line.length, 160);
  assert.ok(!line.includes("\u001b"));
});
