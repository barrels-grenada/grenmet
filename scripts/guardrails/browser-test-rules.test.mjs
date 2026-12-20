// Tests for the browser-test guard (scripts/testing/check-browser-tests.mjs,
// #1259 step 8) and the repository check that runs it in `test:guardrails`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  baseBaseline,
  baseQuarantineDates,
  compare,
  currentQuarantineDates,
  extendedQuarantines,
  formatBaseline,
  QUARANTINE_GREP_SOURCE,
  quarantineProblem,
  raised,
  readBaseline,
  scanRepo,
  scanText,
  stripComments,
} from "../testing/check-browser-tests.mjs";

const REPO = join(import.meta.dirname, "..", "..");
const CONFIG_RETRIES = /retries:\s*process\.env\.CI \? 2 : 0/u;
const CONFIG_GREP = /grepInvert:\s*process\.env\.CI/u;
const CONFIG_FAIL_FLAKY = /failOnFlakyTests:\s*Boolean\(process\.env\.CI\)/u;
const UNANCHORED_GREP = /\/@quarantine\/u/u;
const RENEWED = /cannot be renewed/u;
const FIRST_RETRY = /"on-first-retry"/u;
const TRACE_OFF = /trace: "off"/u;
const RETAIN = /retain-on-failure/u;
const EXPIRED = /expired/u;
const TOO_FAR = /at most 14 days/u;
const BASELINE_ENTRY = /"wait-for-timeout": 1/u;
const TAGGED_JS = 'test("x", { tag: "@journey-a" }, () => {});';
const TAGGED = 'test("x", { tag: "@journey-sign-in" }, async () => {});\n';

const rules = (name, text) => scanText(name, text).map((hit) => hit.rule);

test("a new waitForTimeout is a violation", () => {
  const text = `${TAGGED}await page.waitForTimeout(1000);\n`;
  assert.deepEqual(scanText("a.spec.ts", text), [
    { rule: "wait-for-timeout", line: 2 },
  ]);
});

test("a committed .only is a violation, for test, describe and nested forms", () => {
  assert.deepEqual(rules("a.spec.ts", `${TAGGED}test.only("x", () => {});`), [
    "only",
  ]);
  assert.deepEqual(
    rules("a.spec.ts", `${TAGGED}test.describe.only("x", () => {});`),
    ["only"]
  );
});

test("CSS and XPath locators are violations; role and label locators are not", () => {
  const bad = [
    'page.locator(".card")',
    "page.locator(`//div`)",
    "page\n  .locator('form button')",
    'page.$("a")',
    'page.waitForSelector("#x")',
  ];
  for (const code of bad) {
    assert.deepEqual(
      rules("a.spec.ts", `${TAGGED}${code};`),
      ["css-locator"],
      code
    );
  }
  const good = [
    'page.getByRole("button", { name: "Save" })',
    'page.getByLabel("Email")',
    'page.getByTestId("price")',
    "page.getByRole('row').locator(page.getByText('x'))",
  ];
  for (const code of good) {
    assert.deepEqual(rules("a.spec.ts", `${TAGGED}${code};`), [], code);
  }
});

test("a spec without a journey tag is a violation; a helper file is not a spec", () => {
  assert.deepEqual(rules("a.spec.ts", 'test("x", () => {});'), ["journey-tag"]);
  assert.deepEqual(rules("helper.ts", 'test("x", () => {});'), []);
  assert.deepEqual(rules("a.spec.ts", TAGGED), []);
  assert.deepEqual(
    rules("a.spec.ts", '// @journey-sign-in\ntest("x", () => {});'),
    ["journey-tag"]
  );
});

test("comments do not hide or cause a violation", () => {
  const text = `${TAGGED}// await page.waitForTimeout(1000);\n/* page.locator(".x") */\nconst url = "http://example.com/a//b";\n`;
  assert.deepEqual(scanText("a.spec.ts", text), []);
  assert.equal(stripComments("a // b\nc").split("\n").length, 2);
});

test("a stray quote in a regular expression cannot swallow the file", () => {
  const text = `${TAGGED}const re = /["']/u;\nawait page.waitForTimeout(5);\n`;
  assert.deepEqual(rules("a.spec.ts", text), ["wait-for-timeout"]);
});

test("the ratchet fails a new hit and a fixed hit that is still listed", () => {
  const found = { "a.spec.ts": [{ rule: "wait-for-timeout", line: 3 }] };
  assert.equal(compare(found, {}).newHits.length, 1);
  assert.equal(
    compare(found, { "a.spec.ts": { "wait-for-timeout": 1 } }).newHits.length,
    0
  );
  const second = {
    "a.spec.ts": [
      { rule: "wait-for-timeout", line: 3 },
      { rule: "wait-for-timeout", line: 9 },
    ],
  };
  assert.equal(
    compare(second, { "a.spec.ts": { "wait-for-timeout": 1 } }).newHits.length,
    1
  );
  assert.equal(
    compare({}, { "a.spec.ts": { "wait-for-timeout": 1 } }).stale.length,
    1
  );
  assert.match(formatBaseline(found), BASELINE_ENTRY);
});

test("other test file extensions and bracket or spaced .only are covered", () => {
  assert.deepEqual(rules("a.spec.mjs", "test.only('x', () => {});"), [
    "only",
    "journey-tag",
  ]);
  for (const name of ["a.spec.js", "a.spec.cjs"]) {
    assert.deepEqual(rules(name, TAGGED_JS), []);
  }
  for (const code of [
    "test. only('x')",
    'test["only"]("x")',
    "test.describe\n  .only('x')",
  ]) {
    assert.deepEqual(rules("a.spec.ts", `${TAGGED}${code};`), ["only"], code);
  }
});

test("scanRepo covers apps/*/*/e2e and tests/staging, and skips build output", () => {
  const root = mkdtempSync(join(tmpdir(), "browser-rules-"));
  const put = (path, text) => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  put("apps/web/demo/e2e/a.spec.ts", `${TAGGED}await page.waitForTimeout(1);`);
  put("apps/pwa/demo/e2e/b.spec.ts", TAGGED);
  put("tests/staging/c.spec.ts", 'test("x", () => {});');
  put("apps/web/demo/src/not-a-browser-test.ts", "page.waitForTimeout(1);");
  put("apps/web/demo/e2e/node_modules/pkg/index.ts", "page.waitForTimeout(1);");
  const found = scanRepo(root);
  assert.deepEqual(Object.keys(found).sort(), [
    "apps/web/demo/e2e/a.spec.ts",
    "tests/staging/c.spec.ts",
  ]);
});

test("the repository has no browser-test violation beyond the baseline", () => {
  const problems = compare(scanRepo(), readBaseline());
  assert.deepEqual(
    problems,
    { newHits: [], stale: [] },
    "fix the hit, or after fixing one run: node scripts/testing/check-browser-tests.mjs --update"
  );
});

test("a baseline that rose compared with the base fails; a shrunk or equal one does not", () => {
  const base = { "a.spec.ts": { "wait-for-timeout": 1 } };
  assert.deepEqual(raised(base, base), []);
  assert.deepEqual(raised({ "a.spec.ts": {} }, base), []);
  assert.deepEqual(raised({}, base), []);
  assert.deepEqual(raised({ "a.spec.ts": { "wait-for-timeout": 2 } }, base), [
    { file: "a.spec.ts", rule: "wait-for-timeout", count: 2, before: 1 },
  ]);
  assert.equal(raised({ "b.spec.ts": { only: 1 } }, base).length, 1);
  assert.equal(raised({ "a.spec.ts": { "css-locator": 1 } }, base).length, 1);
});

test("baseBaseline reads the file on the merge-base, and null when the base has none", () => {
  const repo = mkdtempSync(join(tmpdir(), "browser-base-"));
  const git = (...args) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
      {
        cwd: repo,
        stdio: "pipe",
      }
    );
  git("init", "-q", "-b", "dev");
  writeFileSync(join(repo, "README"), "x");
  git("add", "-A");
  git("commit", "-q", "-m", "base without a baseline");
  git("checkout", "-q", "-b", "task");
  // The base has no baseline file: this branch's file is the initial baseline.
  assert.deepEqual(baseBaseline("dev", repo), {
    baseline: null,
    unresolved: false,
  });
  assert.deepEqual(baseBaseline("nope", repo), {
    baseline: null,
    unresolved: true,
  });
});

test("the baseline has not risen compared with the merge-base with origin/dev", (context) => {
  const base = baseBaseline();
  if (base.unresolved) {
    context.skip("origin/dev is not available in this checkout");
    return;
  }
  const rises = base.baseline ? raised(readBaseline(), base.baseline) : [];
  assert.deepEqual(rises, [], "the baseline may only shrink: fix the hit");
});

const TODAY = new Date("2026-12-09T12:00:00Z");
const quarantined = (tag) =>
  scanText(
    "a.spec.ts",
    `test("x", { tag: ["@journey-a", "${tag}"] }, () => {});`,
    TODAY
  ).map((hit) => hit.rule);

test("a quarantine tag needs an issue number and a date within 14 days", () => {
  assert.deepEqual(quarantined("@quarantine-issue-3075-until-2026-12-23"), []);
  assert.deepEqual(quarantined("@quarantine-issue-3075-until-2026-12-09"), []);
  for (const bad of [
    "@quarantine",
    "@quarantine-until-2026-12-20",
    "@quarantine-issue-3075",
    "@quarantine-issue-x-until-2026-12-20",
    "@quarantine-issue-3075-until-2026-02-30",
  ]) {
    assert.deepEqual(quarantined(bad), ["quarantine"], bad);
  }
});

test("a quarantine tag fails once its date has passed or is more than 14 days away", () => {
  assert.match(
    quarantineProblem("@quarantine-issue-3075-until-2026-12-08", TODAY),
    EXPIRED
  );
  assert.match(
    quarantineProblem("@quarantine-issue-3075-until-2026-12-24", TODAY),
    TOO_FAR
  );
  assert.equal(
    quarantineProblem("@quarantine-issue-3075-until-2026-12-23", TODAY),
    null
  );
});

test("a quarantine tag in a comment is ignored", () => {
  assert.deepEqual(
    scanText("a.spec.ts", `${TAGGED}// @quarantine soon\n`, TODAY),
    []
  );
});

test("every Playwright config retries twice in CI, keeps first-retry traces and skips quarantined tests", () => {
  const configs = [
    "tests/staging/playwright.config.ts",
    "scripts/ci/ui-smoke/playwright.config.mjs",
  ];
  for (const group of ["web", "pwa"]) {
    for (const app of readdirSync(join(REPO, "apps", group))) {
      const file = `apps/${group}/${app}/playwright.config.ts`;
      try {
        readFileSync(join(REPO, file));
        configs.push(file);
      } catch {
        // The app has no Playwright config.
      }
    }
  }
  assert.ok(configs.length > 1);
  for (const file of configs) {
    const text = readFileSync(join(REPO, file), "utf8");
    assert.match(text, CONFIG_RETRIES, file);
    // The staging suite sends the Access token on every request and keeps no
    // trace (Playwright traces record request headers); the others keep the
    // first-retry trace.
    if (file === "tests/staging/playwright.config.ts") {
      assert.match(text, TRACE_OFF, file);
    } else {
      assert.match(text, FIRST_RETRY, file);
    }
    assert.match(text, CONFIG_GREP, file);
    assert.match(text, CONFIG_FAIL_FLAKY, file);
    assert.ok(text.includes(QUARANTINE_GREP_SOURCE), file);
    assert.doesNotMatch(text, UNANCHORED_GREP, file);
    assert.doesNotMatch(text, RETAIN, file);
  }
});

test("a quarantine tag is checked in any source file, not only specs", () => {
  const tag = "@quarantine-issue-3075-until-2026-12-23";
  const quarantineHits = (name, code) =>
    scanText(name, code, TODAY)
      .map((hit) => hit.rule)
      .filter((rule) => rule === "quarantine");
  for (const name of [
    "apps/web/demo/e2e/fixtures.ts",
    "apps/web/demo/e2e/helpers/tags.mjs",
    "scripts/ci/ui-smoke/ui-smoke.spec.mjs",
  ]) {
    // A valid tag in a helper is allowed; a bare or half-built one is not.
    assert.deepEqual(quarantineHits(name, `export const T = "${tag}";`), []);
    for (const bad of [
      'export const T = "@quarantine";',
      'export const T = "@quarantine" + suffix;',
      'export const T = "@quarantine-issue-1-until-" + date;',
    ]) {
      assert.deepEqual(
        quarantineHits(name, bad),
        ["quarantine"],
        `${name} ${bad}`
      );
    }
  }
});

test("the configs' grepInvert source is the only exempt mention of the tag", () => {
  const config = `grepInvert: /${QUARANTINE_GREP_SOURCE}/u,\n`;
  assert.deepEqual(scanText("playwright.config.ts", config, TODAY), []);
  assert.deepEqual(
    scanText("playwright.config.ts", "grepInvert: /@quarantine/u,", TODAY).map(
      (hit) => hit.rule
    ),
    ["quarantine"]
  );
});

test("scanRepo reads scripts/ci/ui-smoke for the quarantine rule only", () => {
  const root = mkdtempSync(join(tmpdir(), "browser-rules-smoke-"));
  mkdirSync(join(root, "scripts", "ci", "ui-smoke"), { recursive: true });
  writeFileSync(
    join(root, "scripts", "ci", "ui-smoke", "ui-smoke.spec.mjs"),
    'test("x /@quarantine page", async () => { await page.waitForTimeout(1); });'
  );
  const found = scanRepo(root);
  assert.deepEqual(
    found["scripts/ci/ui-smoke/ui-smoke.spec.mjs"].map((hit) => hit.rule),
    ["quarantine"]
  );
});

test("the grepInvert of a config skips only a whole, dated tag", () => {
  const grep = new RegExp(`(?<=^|\\s)${QUARANTINE_GREP_SOURCE}(?=\\s|$)`, "u");
  assert.ok(
    grep.test("flaky test @journey-a @quarantine-issue-1-until-2026-12-20")
  );
  assert.ok(
    grep.test("flaky test @quarantine-issue-1-until-2026-12-20 @journey-a")
  );
  assert.ok(!grep.test("GET /@quarantine/page loads @journey-a"));
  assert.ok(!grep.test("x@quarantine-issue-1-until-2026-12-20"));
});

test("a quarantine cannot be renewed by moving its date later", () => {
  const base = [{ issue: "3075", date: "2026-12-14" }];
  const at = (date, issue = "3075") => [{ file: "a.spec.ts", issue, date }];
  const moved = extendedQuarantines(at("2026-12-20"), base);
  assert.equal(moved.length, 1);
  assert.equal(moved[0].before, "2026-12-14");
  assert.deepEqual(extendedQuarantines(at("2026-12-14"), base), []);
  assert.deepEqual(extendedQuarantines(at("2026-12-10"), base), []);
  // A new quarantine for another issue is not a renewal.
  assert.deepEqual(extendedQuarantines(at("2026-12-20", "3999"), base), []);
  assert.match("a.spec.ts  quarantine for #3075 cannot be renewed", RENEWED);
});

test("baseQuarantineDates reads the tags on the merge-base, and flags an unresolved ref", () => {
  const repo = mkdtempSync(join(tmpdir(), "browser-quarantine-base-"));
  const git = (...args) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
      { cwd: repo, stdio: "pipe" }
    );
  git("init", "-q", "-b", "dev");
  mkdirSync(join(repo, "tests", "staging"), { recursive: true });
  const file = join(repo, "tests", "staging", "a.spec.ts");
  writeFileSync(file, 'tag: "@quarantine-issue-3075-until-2026-12-14"');
  git("add", "-A");
  git("commit", "-q", "-m", "base with a quarantine");
  git("checkout", "-q", "-b", "task");
  writeFileSync(file, 'tag: "@quarantine-issue-3075-until-2026-12-21"');
  const base = baseQuarantineDates("dev", repo);
  assert.deepEqual(base, {
    tags: [{ issue: "3075", date: "2026-12-14" }],
    unresolved: false,
  });
  const current = currentQuarantineDates(repo);
  assert.equal(extendedQuarantines(current, base.tags).length, 1);
  assert.equal(baseQuarantineDates("nope", repo).unresolved, true);
});

test("baseQuarantineDates also reads app e2e suites, nested folders included", () => {
  const repo = mkdtempSync(join(tmpdir(), "browser-quarantine-apps-"));
  const git = (...args) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
      { cwd: repo, stdio: "pipe" }
    );
  git("init", "-q", "-b", "dev");
  const folder = join(repo, "apps", "web", "auth", "e2e", "flows");
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "b.spec.ts"),
    'tag: "@quarantine-issue-4001-until-2026-12-14"'
  );
  git("add", "-A");
  git("commit", "-q", "-m", "base with an app quarantine");
  assert.deepEqual(baseQuarantineDates("dev", repo).tags, [
    { issue: "4001", date: "2026-12-14" },
  ]);
});

test("the repository has no quarantine renewed compared with the merge-base", (context) => {
  const base = baseQuarantineDates();
  if (base.unresolved) {
    context.skip("origin/dev is not available in this checkout");
    return;
  }
  assert.deepEqual(
    extendedQuarantines(currentQuarantineDates(), base.tags),
    []
  );
});
