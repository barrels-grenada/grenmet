#!/usr/bin/env node
// Guard for browser tests (#1259 step 8, #3076). It scans the Playwright
// files in `apps/**/e2e` and `tests/staging` for what can be checked by reading
// the code:
//
//   wait-for-timeout  waitForTimeout(): wait for a state, not for time
//   only              .only(: a committed .only silently skips every other test
//   css-locator       .locator("css or xpath") and the $ / waitForSelector
//                     forms: use getByRole, getByLabel or getByText, or a
//                     data-testid contract through getByTestId
//   quarantine        any @quarantine text that is not the full tag, or a tag
//                     past its date, dated more than 14 days ahead, or dated
//                     later than on the merge-base (flake policy, ADR-0081
//                     step 7, #3075). Every source file in the folders above
//                     and in scripts/ci/ui-smoke is read, not only specs.
//   journey-tag       a *.spec.ts without a journey tag such as
//                     { tag: "@journey-sign-in" } (one journey per file)
//
//   staging-only     the @staging-only tag of tests/staging specs (a journey that
//                     cannot run against the local journeys stack, #4367). Not a
//                     violation: a cap. The count may only shrink, so a new spec
//                     runs locally (docs/testing.md, "Staging journeys, locally").
//
// Existing hits are listed in browser-test-baseline.json and may only shrink:
// a new hit fails, and so does a hit that was fixed but is still listed (run
// with --update to lower the baseline). The baseline is also compared with the
// one on the merge-base with origin/dev: no count or entry may rise there, so
// `--update` cannot be used to add hits. Rules and reasons: docs/testing.md,
// "Writing browser tests".
//
// Limit: it reads code, not values. A selector held in a variable
// (`const card = ".card"; page.locator(card)`) or built elsewhere is not seen;
// review catches that.
//
//   node scripts/testing/check-browser-tests.mjs            check
//   node scripts/testing/check-browser-tests.mjs --update   rewrite the baseline
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
export const BASELINE_FILE = join(HERE, "browser-test-baseline.json");

const SKIPPED_DIRS = new Set([
  "node_modules",
  "test-results",
  "playwright-report",
  "blob-report",
  ".next",
]);
const SOURCE = /\.(?:ts|tsx|mts|js|jsx|mjs|cjs)$/u;
const SPEC = /\.spec\.(?:ts|tsx|mts|js|jsx|mjs|cjs)$/u;
const JOURNEY_TAG = /@journey-[a-z0-9]+(?:-[a-z0-9]+)*/u;

// A quarantined test carries { tag: "@quarantine-issue-<number>-until-<date>" }
// with the date as YYYY-MM-DD, at most 14 days from today: fix or delete it by then.
export const QUARANTINE_DAYS = 14;
const QUARANTINE_TOKEN = /@quarantine[\w-]*/gu;
// The one place the tag may appear without a date: the grepInvert of the
// Playwright configs, written as this exact regular expression source.
export const QUARANTINE_GREP_SOURCE = String.raw`@quarantine-issue-\d+-until-\d{4}-\d{2}-\d{2}`;
// Folders scanned for the quarantine rule only (they hold no journey specs).
const QUARANTINE_ONLY_DIRS = [join("scripts", "ci", "ui-smoke")];
const QUARANTINE_FORM =
  /^@quarantine-issue-(\d+)-until-(\d{4})-(\d{2})-(\d{2})$/u;
const DAY_MS = 86_400_000;

/** Why a quarantine tag is not allowed on `today`, or null when it is. */
export function quarantineProblem(tag, today = new Date()) {
  const form = QUARANTINE_FORM.exec(tag);
  if (!form) {
    return 'use the form "@quarantine-issue-<number>-until-<YYYY-MM-DD>"';
  }
  const [, , year, month, day] = form;
  const until = Date.UTC(Number(year), Number(month) - 1, Number(day));
  const valid = new Date(until);
  if (
    valid.getUTCFullYear() !== Number(year) ||
    valid.getUTCMonth() !== Number(month) - 1 ||
    valid.getUTCDate() !== Number(day)
  ) {
    return "the date is not a real date";
  }
  const now = Date.UTC(
    today.getUTCFullYear(),
    today.getUTCMonth(),
    today.getUTCDate()
  );
  if (until < now) {
    return "the quarantine has expired: fix the test or delete it";
  }
  if (until - now > QUARANTINE_DAYS * DAY_MS) {
    return `a quarantine lasts at most ${QUARANTINE_DAYS} days: pick an earlier date`;
  }
  return null;
}

// The @staging-only tag, counted in tests/staging specs only (the config's
// grepInvert mentions it too, and is not a spec).
const STAGING_ONLY_TAG = /@staging-only(?![\w-])/gu;
const STAGING_SPEC_DIR = "tests/staging/";

/** How many @staging-only tags `text` carries when `name` is a tests/staging spec. */
export function countStagingOnly(name, text) {
  if (!(name.startsWith(STAGING_SPEC_DIR) && SPEC.test(name))) return 0;
  return [...stripComments(text).matchAll(STAGING_ONLY_TAG)].length;
}

/** The @staging-only tags of the working tree. */
export function currentStagingOnly(root = REPO) {
  let total = 0;
  for (const { name, text } of scannedFiles(root)) {
    total += countStagingOnly(name, text);
  }
  return total;
}

/** The cap stored in a baseline file's `stagingOnly`, or null when it has none. */
export function readStagingOnlyCap(file = BASELINE_FILE) {
  const cap = JSON.parse(readFileSync(file, "utf8")).stagingOnly;
  return Number.isInteger(cap) ? cap : null;
}

/** The cap on the merge-base of HEAD and `ref`, or null (none yet, or unresolved). */
export function baseStagingOnlyCap(ref = "origin/dev", cwd = REPO) {
  try {
    const run = (...args) =>
      execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        stdio: "pipe",
      }).trim();
    const mergeBase = run("merge-base", "HEAD", ref);
    const path = relative(REPO, BASELINE_FILE).split("\\").join("/");
    const cap = JSON.parse(run("show", `${mergeBase}:${path}`)).stagingOnly;
    return Number.isInteger(cap) ? cap : null;
  } catch {
    return null;
  }
}

/** Problems with the @staging-only cap: above it, below it (ratchet down), or raised. */
export function stagingOnlyProblems(count, cap, baseCap) {
  const lines = [];
  if (cap === null) {
    lines.push(
      `scripts/testing/browser-test-baseline.json has no "stagingOnly" cap; run node scripts/testing/check-browser-tests.mjs --update`
    );
    return lines;
  }
  if (count > cap) {
    lines.push(
      `tests/staging  ${count} @staging-only tags, the cap is ${cap}: make the journey run on the local journeys stack (STAGING_TARGET=local) instead of tagging it`
    );
  }
  if (count < cap) {
    lines.push(
      `tests/staging  ${count} @staging-only tags, the cap still says ${cap}: run node scripts/testing/check-browser-tests.mjs --update to lower it`
    );
  }
  if (baseCap !== null && cap > baseCap) {
    lines.push(
      `tests/staging  the @staging-only cap rose from ${baseCap} to ${cap} compared with the merge-base; it may only shrink`
    );
  }
  return lines;
}

export const RULES = {
  "wait-for-timeout": {
    pattern: /\bwaitForTimeout\s*\(/gu,
    hint: "wait for a state with an expect assertion or expect.poll, not for time",
  },
  only: {
    pattern: /\.\s*only\s*\(|\[\s*["'`]only["'`]\s*\]/gu,
    hint: "remove .only: it skips every other test in the run",
  },
  "css-locator": {
    pattern:
      /\.(?:locator|waitForSelector|\$\$?|\$\$?eval)\s*\(\s*["'`]|\.frameLocator\s*\(\s*["'`]/gu,
    hint: "use getByRole, getByLabel or getByText; getByTestId only for a stated data-testid contract",
  },
  quarantine: {
    hint: "quarantine tag as @quarantine-issue-<number>-until-<YYYY-MM-DD>, at most 14 days ahead (a bare @quarantine is malformed); expired ones must be fixed or deleted",
  },
  "journey-tag": {
    hint: 'tag the file with its journey, for example test.describe("...", { tag: "@journey-sign-in" }, ...)',
  },
};

const blank = (chunk) => chunk.replace(/[^\n]/gu, " ");

/** Where a comment starting at `index` ends, or -1 when none starts there. */
function commentEnd(text, index) {
  const two = text.slice(index, index + 2);
  if (two === "//") {
    const end = text.indexOf("\n", index);
    return end === -1 ? text.length : end;
  }
  if (two === "/*") {
    const end = text.indexOf("*/", index + 2);
    return end === -1 ? text.length : end + 2;
  }
  return -1;
}

/** Where the string starting at `index` ends (after its closing quote). */
function stringEnd(text, index) {
  const quote = text[index];
  let stop = index + 1;
  while (stop < text.length && text[stop] !== quote) {
    if (text[stop] === "\\") stop += 1;
    else if (quote !== "`" && text[stop] === "\n") break;
    stop += 1;
  }
  return stop + 1;
}

/**
 * The code with comments blanked out (newlines kept, so line numbers hold) and
 * string contents left alone. Quoted strings end at a line break, so one
 * stray quote inside a regular expression cannot swallow the rest of the file.
 */
export function stripComments(text) {
  let out = "";
  let index = 0;
  while (index < text.length) {
    const commentStop = commentEnd(text, index);
    const char = text[index];
    let stop = index + 1;
    if (commentStop !== -1) {
      stop = commentStop;
      out += blank(text.slice(index, stop));
    } else if (char === '"' || char === "'" || char === "`") {
      stop = stringEnd(text, index);
      out += text.slice(index, stop);
    } else {
      out += char;
    }
    index = stop;
  }
  return out;
}

/** Every hit in one file: [{ rule, line }]. `name` decides whether it is a spec. */
export function scanText(name, text, today = new Date()) {
  const code = stripComments(text);
  const hits = [];
  // Any file may carry a tag (a helper, a fixture), so every occurrence must
  // be the full valid form; only the configs' own grepInvert source is exempt.
  const tagged = code
    .split(QUARANTINE_GREP_SOURCE)
    .join(" ".repeat(QUARANTINE_GREP_SOURCE.length));
  for (const match of tagged.matchAll(QUARANTINE_TOKEN)) {
    if (quarantineProblem(match[0], today)) {
      hits.push({
        rule: "quarantine",
        line: code.slice(0, match.index).split("\n").length,
      });
    }
  }
  for (const [rule, { pattern }] of Object.entries(RULES)) {
    if (!pattern) continue;
    for (const match of code.matchAll(pattern)) {
      hits.push({
        rule,
        line: code.slice(0, match.index).split("\n").length,
      });
    }
  }
  if (SPEC.test(name) && !JOURNEY_TAG.test(code)) {
    hits.push({ rule: "journey-tag", line: 1 });
  }
  return hits;
}

function* walk(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (SKIPPED_DIRS.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else if (SOURCE.test(entry.name)) yield path;
  }
}

/** The directories the guard covers: apps/<group>/<app>/e2e and tests/staging. */
function* browserTestDirs(root) {
  const apps = join(root, "apps");
  for (const group of safeDirs(apps)) {
    for (const app of safeDirs(join(apps, group))) {
      yield join(apps, group, app, "e2e");
    }
  }
  yield join(root, "tests", "staging");
}

function safeDirs(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

/** Every scanned source file: { name (repo path), text, quarantineOnly }. */
function* scannedFiles(root) {
  const dirs = [
    ...[...browserTestDirs(root)].map((dir) => [dir, false]),
    ...QUARANTINE_ONLY_DIRS.map((dir) => [join(root, dir), true]),
  ];
  for (const [dir, quarantineOnly] of dirs) {
    for (const file of walk(dir)) {
      yield {
        name: relative(root, file).split("\\").join("/"),
        text: readFileSync(file, "utf8"),
        quarantineOnly,
      };
    }
  }
}

/** { "<repo path>": [{ rule, line }] } for every file with a hit. */
export function scanRepo(root = REPO) {
  const found = {};
  for (const { name, text, quarantineOnly } of scannedFiles(root)) {
    const hits = scanText(name, text).filter(
      (hit) => !quarantineOnly || hit.rule === "quarantine"
    );
    if (hits.length > 0) found[name] = hits;
  }
  return found;
}

const QUARANTINE_DATED =
  /@quarantine-issue-(\d+)-until-(\d{4}-\d{2}-\d{2})(?![\w-])/gu;

/** [{ file, issue, date }] for each well-formed quarantine tag in `text`. */
export function quarantineDates(name, text) {
  const code = stripComments(text);
  return [...code.matchAll(QUARANTINE_DATED)].map((match) => ({
    file: name,
    issue: match[1],
    date: match[2],
  }));
}

/** The dated quarantine tags of the working tree. */
export function currentQuarantineDates(root = REPO) {
  const tags = [];
  for (const { name, text } of scannedFiles(root)) {
    tags.push(...quarantineDates(name, text));
  }
  return tags;
}

/**
 * The dated quarantine tags on the merge-base of HEAD and `ref`, or
 * { unresolved: true } when the ref cannot be resolved. Found with git grep, so
 * a tag that moved to another file is still matched by its issue number.
 */
export function baseQuarantineDates(ref = "origin/dev", cwd = REPO) {
  const run = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  let mergeBase;
  try {
    mergeBase = run("merge-base", "HEAD", ref);
  } catch {
    return { tags: [], unresolved: true };
  }
  let out = "";
  try {
    out = run(
      "grep",
      "-h",
      "-o",
      "-E",
      "@quarantine-issue-[0-9]+-until-[0-9]{4}-[0-9]{2}-[0-9]{2}",
      mergeBase,
      "--",
      "apps/*/*/e2e/*",
      "tests/staging",
      "scripts/ci/ui-smoke"
    );
  } catch {
    // git grep exits 1 when nothing matches: the base has no quarantine.
  }
  const tags = [...out.matchAll(QUARANTINE_DATED)].map((match) => ({
    issue: match[1],
    date: match[2],
  }));
  return { tags, unresolved: false };
}

/**
 * Current tags dated later than the latest date the same issue had on the
 * merge-base: a quarantine may be shortened or dropped, never renewed.
 */
export function extendedQuarantines(current, base) {
  const latest = new Map();
  for (const { issue, date } of base) {
    if (!latest.has(issue) || date > latest.get(issue)) latest.set(issue, date);
  }
  return current
    .filter(({ issue, date }) => latest.has(issue) && date > latest.get(issue))
    .map((tag) => ({ ...tag, before: latest.get(tag.issue) }));
}

/** { file: { rule: count } } from a scan. */
export function countHits(found) {
  const counts = {};
  for (const [file, hits] of Object.entries(found)) {
    counts[file] = {};
    for (const { rule } of hits) {
      counts[file][rule] = (counts[file][rule] ?? 0) + 1;
    }
  }
  return counts;
}

/** Problems: new hits (fail) and fixed hits still listed (fail, ratchet down). */
export function compare(found, baseline) {
  const counts = countHits(found);
  const newHits = [];
  const stale = [];
  for (const [file, rules] of Object.entries(counts)) {
    for (const [rule, count] of Object.entries(rules)) {
      const allowed = baseline[file]?.[rule] ?? 0;
      if (count > allowed) {
        const lines = found[file]
          .filter((hit) => hit.rule === rule)
          .map((hit) => hit.line);
        newHits.push({ file, rule, count, allowed, lines });
      }
    }
  }
  for (const [file, rules] of Object.entries(baseline)) {
    for (const [rule, allowed] of Object.entries(rules)) {
      const count = counts[file]?.[rule] ?? 0;
      if (count < allowed) stale.push({ file, rule, count, allowed });
    }
  }
  return { newHits, stale };
}

export function readBaseline(file = BASELINE_FILE) {
  return JSON.parse(readFileSync(file, "utf8")).files ?? {};
}

/** Entries of `current` whose count is above the same entry in `base`. */
export function raised(current, base) {
  const rises = [];
  for (const [file, rules] of Object.entries(current)) {
    for (const [rule, count] of Object.entries(rules)) {
      const before = base[file]?.[rule] ?? 0;
      if (count > before) rises.push({ file, rule, count, before });
    }
  }
  return rises;
}

/**
 * The baseline on the merge-base of HEAD and `ref`, or null when there is none
 * (the file is new on this branch: it is the initial baseline) or the ref
 * cannot be resolved (a shallow checkout; `unresolved` is then set).
 */
export function baseBaseline(ref = "origin/dev", cwd = REPO) {
  const run = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  let mergeBase;
  try {
    mergeBase = run("merge-base", "HEAD", ref);
  } catch {
    return { baseline: null, unresolved: true };
  }
  try {
    const path = relative(REPO, BASELINE_FILE).split("\\").join("/");
    const text = run("show", `${mergeBase}:${path}`);
    return { baseline: JSON.parse(text).files ?? {}, unresolved: false };
  } catch {
    return { baseline: null, unresolved: false };
  }
}

export function formatBaseline(found, stagingOnly = 0) {
  const counts = countHits(found);
  const files = {};
  for (const file of Object.keys(counts).sort()) {
    files[file] = Object.fromEntries(Object.entries(counts[file]).sort());
  }
  return `${JSON.stringify({ files, stagingOnly }, null, 2)}\n`;
}

function report({ newHits, stale, rises = [], extended = [] }) {
  const lines = [];
  for (const { file, issue, date, before } of extended) {
    lines.push(
      `${file}  quarantine for #${issue} was moved from ${before} to ${date} compared with the merge-base; a quarantine cannot be renewed: fix the test or delete it`
    );
  }
  for (const { file, rule, count, before } of rises) {
    lines.push(
      `${file}  ${rule}: baseline rose from ${before} to ${count} compared with the merge-base; the baseline may only shrink, so fix the hit instead`
    );
  }
  for (const { file, rule, count, allowed, lines: at } of newHits) {
    lines.push(
      `${file}:${at.join(",")}  ${rule} (${count}, baseline allows ${allowed}): ${RULES[rule].hint}`
    );
  }
  for (const { file, rule, count, allowed } of stale) {
    lines.push(
      `${file}  ${rule} is now ${count}, baseline still lists ${allowed}: run node scripts/testing/check-browser-tests.mjs --update to lower it`
    );
  }
  return lines;
}

function main(argv) {
  const found = scanRepo();
  if (argv.includes("--update")) {
    writeFileSync(BASELINE_FILE, formatBaseline(found, currentStagingOnly()));
    console.log(`Wrote ${relative(REPO, BASELINE_FILE)}.`);
    return 0;
  }
  const baseline = readBaseline();
  const problems = compare(found, baseline);
  const base = baseBaseline();
  if (base.unresolved) {
    console.warn(
      "Browser test rules: origin/dev not found, so the baseline could not be compared with the merge-base."
    );
  }
  problems.rises = base.baseline ? raised(baseline, base.baseline) : [];
  const baseTags = baseQuarantineDates();
  problems.extended = extendedQuarantines(
    currentQuarantineDates(),
    baseTags.tags
  );
  const lines = [
    ...report(problems),
    ...stagingOnlyProblems(
      currentStagingOnly(),
      readStagingOnlyCap(),
      baseStagingOnlyCap()
    ),
  ];
  if (lines.length > 0) {
    console.error(`Browser test rules (docs/testing.md):\n${lines.join("\n")}`);
    return 1;
  }
  console.log("Browser test rules: no new violations.");
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
