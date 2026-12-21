import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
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

const RECEIVED_LINE = /Received: b/u;
const STACK_LINE = /at spec\.ts:12:5/u;
const SNIPPET_LINE = /> 12 \| await expect/u;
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

const SKIPPED_DIRS = new Set(["node_modules", "playwright-report"]);
const LOCAL_IMPORT = /(?:from|import\()\s*["'](\.[^"']+)["']/gu;
const SOURCE_FILE = /\.(?:ts|mts|js|mjs)$/u;
const SPEC_FILE = /\.spec\.(?:ts|mts|js|mjs)$/u;
const MARKER_LINE = /^\s*\/\/ guard-allow-redacted\s*$/mu;

// Every .ts file under tests/staging, subfolders included.
function walk(folder = dir) {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = new URL(entry.name + (entry.isDirectory() ? "/" : ""), folder);
    if (entry.isDirectory()) {
      return SKIPPED_DIRS.has(entry.name) ||
        entry.name.startsWith("test-results")
        ? []
        : walk(path);
    }
    return SOURCE_FILE.test(entry.name) ? [path] : [];
  });
}

function resolveImport(from, specifier) {
  for (const suffix of ["", ".ts", ".mts", ".js", ".mjs", "/index.ts"]) {
    const url = new URL(specifier + suffix, from);
    if (
      url.href.startsWith(dir.href) &&
      url.pathname.endsWith(".ts") &&
      existsSync(url)
    ) {
      return url;
    }
  }
}

// The files the signed-in project can load: each signed-in spec and, from it,
// every module it imports, at any depth and in any subfolder.
function signedInFiles() {
  const queue = walk().filter(
    (url) =>
      SPEC_FILE.test(url.pathname) &&
      usesSignedInFixture(readFileSync(url, "utf8"))
  );
  const seen = new Map(queue.map((url) => [url.href, url]));
  for (const url of queue) {
    for (const match of readFileSync(url, "utf8").matchAll(LOCAL_IMPORT)) {
      const next = resolveImport(url, match[1]);
      if (next && !seen.has(next.href)) {
        seen.set(next.href, next);
        queue.push(next);
      }
    }
  }
  return [...seen.values()];
}

test("the signed-in file set reaches subfolders and shared helpers", () => {
  const names = signedInFiles().map((url) => url.pathname);
  assert.ok(names.some((name) => name.endsWith("/pwa-app.ts")));
  assert.ok(names.some((name) => name.endsWith("/staging.ts")));
  assert.ok(names.some((name) => name.endsWith("/signed-in-safe.ts")));
  assert.ok(names.some((name) => name.endsWith("/page-health.ts")));
  assert.ok(walk().length >= names.length);
});

test("signed-in specs and every module they load assert and fail only with safe matchers and fixed messages", () => {
  const files = signedInFiles();
  assert.ok(files.length > 0, "there are signed-in specs");
  const offenders = Object.fromEntries(
    files
      .map((url) => [
        url.pathname.slice(dir.pathname.length),
        unsafeAssertions(readFileSync(url, "utf8")),
      ])
      .filter(([, found]) => found.length > 0)
  );
  assert.deepEqual(offenders, {});
});

test("a message that is not a fixed string literal is flagged", () => {
  const bad = [
    "expect(total, label).toBe(1)",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: source text under test
    "expect(total, `${label}: count`).toBe(1)",
    'expect(total, "count: " + label).toBe(1)',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: source text under test
    "throw new Error(`could not read ${row}`)",
    "throw new Error(message)",
    "throw new Error('a' + b)",
    "await expect.poll(fn, { message: text }).toBe(true)",
    "expectNone(list, label)",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: source text under test
    "await expect.poll(fn, { message: `${x} is wrong` }).toBe(true)",
  ];
  for (const source of bad) {
    assert.notDeepEqual(unsafeAssertions(source), [], source);
  }
});

test("fixed string messages pass, and a redacted message needs its mark", () => {
  const good = [
    'expect(total, "the count is wrong").toBe(1)',
    "expect(total, `the count is wrong`).toBe(1)",
    'expect(fn(a, b), "text, with a comma").toBe(1)',
    'throw new Error("a fixed text")',
    'await expect.poll(fn, { message: "fixed", timeout: 5 }).toBe(true)',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: source text under test
    "// guard-allow-redacted\nthrow new Error(`shows ${report}`)",
  ];
  for (const source of good) {
    assert.deepEqual(unsafeAssertions(source), [], source);
  }
  assert.notDeepEqual(
    // biome-ignore lint/suspicious/noTemplateCurlyInString: source text under test
    unsafeAssertions("throw new Error(`shows ${report}`)"),
    []
  );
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
    "expect(response?.status(), 'an error status').toBeLessThan(400)",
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

test("other projects print the stack and snippet as list does", () => {
  const out = formatResult({
    errors: [
      {
        message: "Expected: a\nReceived: b",
        snippet: "> 12 | await expect(x).toBe(1)",
        stack: "Error: Expected: a\nReceived: b\n    at spec.ts:12:5",
      },
    ],
    project: "desktop",
    retry: 0,
    status: "failed",
    title: "Public > home",
  });
  assert.match(out, RECEIVED_LINE);
  assert.match(out, STACK_LINE);
  assert.match(out, SNIPPET_LINE);
});

test("only staging.ts and signed-in-safe.ts may carry the redacted-message marker", () => {
  const sites = walk()
    .filter((url) => MARKER_LINE.test(readFileSync(url, "utf8")))
    .map((url) => url.pathname.slice(dir.pathname.length))
    .sort();
  assert.deepEqual(sites, ["signed-in-safe.ts", "staging.ts"]);
});

test("the marker works only as a comment on the line directly above", () => {
  // biome-ignore lint/suspicious/noTemplateCurlyInString: source text under test
  const call = "throw new Error(`shows ${report}`)";
  assert.deepEqual(unsafeAssertions(`// guard-allow-redacted\n${call}`), []);
  const bad = [
    `// guard-allow-redacted\n\n${call}`,
    `const s = "// guard-allow-redacted";\n${call}`,
    `// guard-allow-redacted: reason\n${call}`,
    `${call} // guard-allow-redacted`,
  ];
  for (const source of bad) {
    assert.notDeepEqual(unsafeAssertions(source), [], source);
  }
});

test("any error class, a bare Error() and Promise.reject are checked", () => {
  const bad = [
    "throw new TypeError(message)",
    "throw Error(message)",
    "throw new RangeError('a' + b)",
    "return Promise.reject(message)",
  ];
  for (const source of bad) {
    assert.notDeepEqual(unsafeAssertions(source), [], source);
  }
  for (const source of [
    'throw new TypeError("fixed")',
    "throw Error('fixed')",
    "return Promise.reject(new Error('fixed'))",
  ]) {
    assert.deepEqual(unsafeAssertions(source), [], source);
  }
});
