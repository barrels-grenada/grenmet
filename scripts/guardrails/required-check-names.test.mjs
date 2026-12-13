// Every check that infra/github/rulesets.json requires (dev, staging, main) must
// come from exactly one job per trigger family across .github/workflows: one in
// the workflows that run for pull requests and pushes, and, where a merge queue
// needs the name too, one in a workflow that runs on merge_group only (#3268).
// A second job in the same family with the same name could report green under a
// required name and shadow the real one (#3537).
// Part of #3522. No YAML library at the repo root, so jobs are read by indent:
// a job is a two-space key under `jobs:`; its check name is its four-space
// `name:` or, without one, the key.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const ROOT = new URL("../../", import.meta.url);
const JOBS_LINE = /^jobs:[ \t]*(?:#.*)?$/u;
const TOP_LEVEL_KEY = /^\S/u;
const TRAILING_COMMENT = /\s+#.*$/u;
const ON_BLOCK = /^(?:"on"|'on'|on):[ \t]*(.*)$/mu;
const ON_BLOCKS = /^(?:"on"|'on'|on):/gmu;
// What a plain trigger list may contain; anything else (an anchor `&`, an
// alias `*`, a tag `!`, a colon, ...) is not read and counts as the ordinary family.
const PLAIN_TRIGGERS = /^[a-z_,\s[\]{}'"]*$/u;
const WORD = /[a-z_]+/gu;

const INDENTED = /^[ \t]/u;
// Characters YAML reads as a line break (a lone CR, NEL, LS, PS) or does not
// allow at all (control characters, BOM). The reader splits on \n only, so any
// of these could hide a line inside a comment or a deeper line.
const HIDDEN_BREAKS = /\r(?!\n)|[\u0085\u2028\u2029]/u;
const ALLOWED_CONTROLS = new Set([9, 10, 13]);

/** The first line (1-based) holding a hidden break or non-printable character, or 0. */
function hiddenCharacterLine(text) {
  const broken = HIDDEN_BREAKS.exec(text);
  let at = broken ? broken.index : -1;
  for (let i = 0; i < text.length && (at === -1 || i < at); i++) {
    const code = text.charCodeAt(i);
    const control =
      (code < 32 && !ALLOWED_CONTROLS.has(code)) ||
      (code >= 127 && code <= 159);
    if (control || code === 0xfe_ff || code >= 0xff_fe) {
      at = i;
      break;
    }
  }
  return at === -1 ? 0 : text.slice(0, at).split("\n").length;
}

// The start of a GitHub Actions expression, split so no lint rule mistakes it
// for a template string.
const EXPRESSION_OPEN = "${{";
const TRAILING_CR = /\r$/u;
const NULL_NAME = /^(?:~|null|Null|NULL)$/u;
// Real workflows whose job name holds a `${{ }}` expression that could complete
// a required check name. Each was checked by hand; a new one needs review.
// build-web-images.yml#build: "Build ${{ matrix.image }}", the matrix is the
// built image names (select-images.mjs), never "Web Apps"; push-only workflow.
// The entry pins the exact name text, so editing the name fails the file.
const EXPRESSION_NAME_ALLOWED = new Set([
  `build-web-images.yml#build#Build ${EXPRESSION_OPEN} matrix.image }}`,
]);
const JOBS_KEY_ANY = /^["']?jobs["']?[ \t]*:/u;
const DOCUMENT_MARK = /^(?:---|\.\.\.)/u;
const JOB_ID_LINE = /^( +)([A-Za-z0-9_-]+):[ \t]*(?:#.*)?$/u;
const PROPERTY_KEY = /^( +)(.*)$/u;
const NAME_KEY_ANY = /^["']?name["']?[ \t]*:/u;
const NAME_LINE = /^name:[ \t]+(.*?)[ \t]*$/u;
const DOUBLE_QUOTED = /^"([^"\\]*)"[ \t]*(?:#.*)?$/u;
const SINGLE_QUOTED = /^'([^']*)'[ \t]*(?:#.*)?$/u;
const PLAIN_START_FORBIDDEN = /^[&*!|>[\]{}%@`#,?:'"-]/u;
const PLAIN_FORBIDDEN_INSIDE = /:(?:[ \t]|$)/u;

/** A job name written as a plain or simply quoted scalar; null for anything else. */
function simpleScalar(raw) {
  const double = DOUBLE_QUOTED.exec(raw);
  if (double) {
    return double[1];
  }
  const single = SINGLE_QUOTED.exec(raw);
  if (single) {
    return single[1];
  }
  if (PLAIN_START_FORBIDDEN.test(raw)) {
    return null;
  }
  const plain = raw.replace(TRAILING_COMMENT, "");
  return plain === "" || PLAIN_FORBIDDEN_INSIDE.test(plain) ? null : plain;
}

const isBlank = (line) => line.trim() === "" || line.trim().startsWith("#");

/**
 * Check names defined by a workflow's jobs, read under a strict, simple
 * grammar: { jobs: [{ file, job, name }], problems: ["file:line: why"] }. A
 * line the reader cannot classify is a problem, never guessed at: a spurious
 * failure is the safe direction (simplify the workflow). No YAML library at the
 * repo root.
 */
export function readJobs(file, text, contexts = requiredNames()) {
  const lines = text.split("\n").map((l) => l.replace(TRAILING_CR, ""));
  const jobs = [];
  const problems = [];
  const fail = (index, why) => problems.push(`${file}:${index + 1}: ${why}`);
  const hidden = hiddenCharacterLine(text);
  if (hidden > 0) {
    fail(
      hidden - 1,
      "a hidden line break or non-printable character (CR, NEL, LS, PS, control)"
    );
    return { jobs, problems };
  }
  const keys = lines.flatMap((line, i) => (JOBS_KEY_ANY.test(line) ? [i] : []));
  const marks = lines.flatMap((line, i) =>
    DOCUMENT_MARK.test(line) ? [i] : []
  );
  const firstContent = lines.findIndex((line) => !isBlank(line));
  for (const i of marks) {
    if (i !== firstContent && !(i < firstContent)) {
      fail(i, "a second YAML document (or document end) in a workflow");
    }
  }
  if (keys.length !== 1) {
    fail(
      keys[1] ?? 0,
      `expected exactly one top-level jobs key, found ${keys.length}`
    );
    return { jobs, problems };
  }
  if (!JOBS_LINE.test(lines[keys[0]])) {
    fail(
      keys[0],
      "the jobs key must be a plain `jobs:` (no quotes, flow form or value)"
    );
    return { jobs, problems };
  }
  let jobIndent;
  let propIndent;
  let afterName = false;
  let seenName = false;
  for (let i = keys[0] + 1; i < lines.length; i++) {
    const line = lines[i];
    if (isBlank(line)) {
      continue;
    }
    if (TOP_LEVEL_KEY.test(line)) {
      break;
    }
    if (line.includes("\t")) {
      fail(i, "a tab in the jobs section");
      continue;
    }
    const lead = line.length - line.trimStart().length;
    jobIndent ??= lead;
    if (afterName && lead > propIndent) {
      fail(i, "a job name that continues on the next line");
    }
    afterName = false;
    if (lead < jobIndent) {
      fail(i, "a line indented less than the job ids");
    } else if (lead === jobIndent) {
      const id = JOB_ID_LINE.exec(line);
      if (id) {
        jobs.push({ file, job: id[2], name: id[2] });
        propIndent = undefined;
        seenName = false;
      } else {
        fail(
          i,
          "a job id that is not a plain `id:` (quoted, anchored, flow, dotted or merge key)"
        );
      }
    } else if (jobs.length === 0) {
      fail(i, "a line under jobs that belongs to no job");
    } else {
      propIndent ??= lead;
      if (lead !== propIndent) {
        continue;
      }
      const body = PROPERTY_KEY.exec(line)[2];
      if (body.startsWith("<<") || body.startsWith("?")) {
        fail(i, "a merge key or complex key on a job");
      } else if (NAME_KEY_ANY.test(body)) {
        const name = NAME_LINE.exec(body);
        const value = name ? simpleScalar(name[1]) : null;
        if (value === null || seenName) {
          fail(
            i,
            "a job `name:` that is not a single plain or simply quoted scalar"
          );
        } else if (value !== value.trim()) {
          fail(i, "a job name with leading or trailing whitespace");
        } else if (value === "" || NULL_NAME.test(value)) {
          fail(
            i,
            "an empty or null job name (GitHub falls back to the job id)"
          );
        } else if (
          value.includes(EXPRESSION_OPEN) &&
          !EXPRESSION_NAME_ALLOWED.has(`${file}#${jobs.at(-1).job}#${value}`) &&
          contexts.some((context) =>
            context.startsWith(value.slice(0, value.indexOf(EXPRESSION_OPEN)))
          )
        ) {
          fail(
            i,
            "a job name with an expression that could evaluate to a required check name"
          );
        } else {
          jobs.at(-1).name = value;
          seenName = true;
          afterName = true;
        }
      }
    }
  }
  return { jobs, problems };
}

/** Check names defined by each workflow's jobs: [{ file, job, name }]. */
export function jobChecks(file, text) {
  return readJobs(file, text).jobs;
}

const UNRECOGNISED = "?";
const COMMENT_START = /^#/u;
const BLOCK_KEY = /^( +)([A-Za-z_]+):/u;
const FLOW_OPEN = /[[{]/gu;
const FLOW_CLOSE = /[\]}]/gu;

/**
 * The events a workflow runs on, read from its top-level `on:`. Anything the
 * reader does not recognise (list items, quoted keys, an unclosed flow list)
 * is reported as "?", which counts as the ordinary family.
 */
export function workflowTriggers(text) {
  const start = ON_BLOCK.exec(text);
  if (!start) {
    return [];
  }
  if ((text.match(ON_BLOCKS) ?? []).length > 1) {
    return [UNRECOGNISED];
  }
  let rest = start[1].trim();
  if (COMMENT_START.test(rest)) {
    rest = "";
  }
  rest = rest.replace(TRAILING_COMMENT, "");
  if (rest !== "") {
    if (!PLAIN_TRIGGERS.test(rest)) {
      return [UNRECOGNISED];
    }
    // An indented line after `on: x` continues a plain scalar: not read.
    const following = text
      .slice(start.index + start[0].length)
      .split("\n")
      .slice(1)
      .find((line) => !isBlank(line));
    if (following !== undefined && INDENTED.test(following)) {
      return [UNRECOGNISED];
    }
    const opens = (rest.match(FLOW_OPEN) ?? []).length;
    const closes = (rest.match(FLOW_CLOSE) ?? []).length;
    return opens === closes ? (rest.match(WORD) ?? []) : [UNRECOGNISED];
  }
  const keys = [];
  let indent;
  for (const line of text.slice(start.index).split("\n").slice(1)) {
    if (line.trim() === "" || COMMENT_START.test(line.trim())) {
      continue;
    }
    if (TOP_LEVEL_KEY.test(line)) {
      break;
    }
    const lead = line.length - line.trimStart().length;
    indent ??= lead;
    if (lead !== indent) {
      continue;
    }
    const key = BLOCK_KEY.exec(line);
    keys.push(key ? key[2] : UNRECOGNISED);
  }
  return keys.length > 0 ? keys : [UNRECOGNISED];
}

/** "merge_group" for a workflow that runs only on the merge queue, else "events". */
export function triggerFamily(text) {
  const triggers = workflowTriggers(text);
  return triggers.length > 0 && triggers.every((t) => t === "merge_group")
    ? "merge_group"
    : "events";
}

function workflowFiles() {
  const dir = new URL(".github/workflows/", ROOT);
  return readdirSync(dir)
    .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
    .sort()
    .map((name) => ({ name, text: readFileSync(new URL(name, dir), "utf8") }));
}

function allJobChecks() {
  return workflowFiles().flatMap(({ name, text }) => {
    const family = triggerFamily(text);
    return jobChecks(name, text).map((job) => ({ ...job, family }));
  });
}

/** Every required check name; the reader tests expression names against them. */
function requiredNames() {
  return requiredContexts().map((entry) => entry.context);
}

function requiredContexts() {
  const rulesets = JSON.parse(
    readFileSync(new URL("infra/github/rulesets.json", ROOT), "utf8")
  );
  const found = [];
  for (const ruleset of rulesets) {
    for (const rule of ruleset.rules) {
      for (const check of rule.parameters?.required_status_checks ?? []) {
        found.push({ ruleset: ruleset.name, context: check.context });
      }
    }
  }
  return found;
}

test("the parser reads names, keys, quotes and stops at the next top-level key", () => {
  const text = [
    "name: x",
    "jobs:",
    "  a:",
    "    name: Alpha # note",
    "    runs-on: x",
    "  b:",
    '    name: "Beta # one"',
    "  c:",
    "    runs-on: x",
    "env:",
    "  d:",
    "    name: Not a job",
  ].join("\n");
  assert.deepEqual(
    jobChecks("f.yml", text).map((j) => j.name),
    ["Alpha", "Beta # one", "c"]
  );
});

test("the rulesets require checks, and every one is read", () => {
  const contexts = requiredContexts();
  assert.ok(contexts.length >= 10, "expected the dev, staging and main checks");
  for (const name of ["dev", "staging", "main"]) {
    assert.ok(
      contexts.some((c) => c.ruleset.toLowerCase().includes(name)),
      `no required checks found for ${name}`
    );
  }
});

/** Problems for each required context: defined nowhere, or twice in one family. */
export function definitionProblems(contexts, jobs) {
  const problems = [];
  for (const { ruleset, context } of contexts) {
    const defined = jobs.filter((job) => job.name === context);
    const list = defined.map((job) => `${job.file}#${job.job}`).join(", ");
    if (defined.length === 0) {
      problems.push(`${ruleset}: "${context}" is defined by 0 job(s)`);
    }
    if (defined.length > 0 && !defined.some((job) => job.family === "events")) {
      problems.push(
        `${ruleset}: "${context}" is defined only in merge_group workflows (pull requests would never get it): ${list}`
      );
    }
    for (const family of ["events", "merge_group"]) {
      const inFamily = defined.filter((job) => job.family === family);
      if (inFamily.length > 1) {
        problems.push(
          `${ruleset}: "${context}" is defined by ${inFamily.length} ${family} job(s): ${list}`
        );
      }
    }
  }
  return problems;
}

test("every required check is defined by exactly one job per trigger family (#3522)", () => {
  assert.deepEqual(definitionProblems(requiredContexts(), allJobChecks()), []);
});

test("trigger families: merge_group-only workflows are their own family", () => {
  const only = "on:\n  merge_group:\n    types: [checks_requested]\njobs:\n";
  const both = "on:\n  pull_request:\n  merge_group:\njobs:\n";
  assert.equal(triggerFamily(only), "merge_group");
  assert.equal(triggerFamily(both), "events");
  assert.equal(triggerFamily("on: merge_group\njobs:\n"), "merge_group");
  assert.equal(triggerFamily("on: [push, merge_group]\njobs:\n"), "events");
  assert.equal(triggerFamily("name: x\n"), "events");
});

test("trigger families: every misreadable form counts as the ordinary family", () => {
  const wf = (on) => `${on}\njobs:\n  a:\n    name: CI Success\n`;
  const events = [
    // merge_group listed first, then another event (the key order must not matter)
    "on:\n  merge_group:\n  pull_request:",
    "on:\n  merge_group:\n    types: [checks_requested]\n  pull_request:\n    branches: [dev]",
    "on:\n  merge_group:\n  push:",
    "on:\n  merge_group:\n  workflow_run:",
    "on:\n  merge_group:\n  workflow_call:",
    "on:\n  merge_group:\n  pull_request_target:",
    // a comment on the on: line above the real keys
    "on: # merge_group\n  pull_request:",
    "on: # merge_group\n  merge_group:\n  pull_request:",
    // block list, quoted keys, odd indent, unclosed flow forms
    "on:\n  - merge_group\n  - pull_request",
    'on:\n  "merge_group":\n  "pull_request":',
    "on:\n    merge_group:\n    pull_request:",
    "on: [merge_group,\n  pull_request]",
    "on: {merge_group: {},\n  pull_request: {}}",
    "on: [merge_group, pull_request]",
    "on: merge_group, push",
    // YAML features the reader does not follow: anchor, alias, tag, duplicate key
    "on: &merge_group\n  pull_request:",
    "on: &merge_group\n  push:",
    "on: *merge_group",
    "on: !!seq [merge_group]",
    "on: merge_group\non:\n  pull_request:",
    "on:\n  merge_group:\n'on':\n  pull_request:",
  ];
  for (const on of events) {
    assert.equal(triggerFamily(wf(on)), "events", on);
  }
  const jobsText = (jobs) =>
    `on:\n  pull_request:\n${jobs}\n  a:\n    name: CI Success\n`;
  for (const jobs of ["jobs:", "jobs: # note"]) {
    assert.deepEqual(
      jobChecks("f.yml", jobsText(jobs)).map((j) => j.name),
      ["CI Success"],
      jobs
    );
  }
  const only = [
    "on:\n  merge_group:",
    "on:\n  merge_group:\n    types: [checks_requested]",
    "on: merge_group",
    "on: [merge_group]",
    "on: # note\n  merge_group:\n# comment\n\n    ",
  ];
  for (const on of only) {
    assert.equal(triggerFamily(wf(on)), "merge_group", on);
  }
});

test("one job per family passes; a duplicate in a family or a missing job fails", () => {
  const contexts = [{ ruleset: "Protect dev", context: "Apply risk tier" }];
  const job = (file, family) => ({
    family,
    file,
    job: "risk",
    name: "Apply risk tier",
  });
  assert.deepEqual(
    definitionProblems(contexts, [
      job("a.yml", "events"),
      job("b.yml", "merge_group"),
    ]),
    []
  );
  assert.deepEqual(definitionProblems(contexts, [job("a.yml", "events")]), []);
  assert.equal(
    definitionProblems(contexts, [
      job("a.yml", "events"),
      job("c.yml", "events"),
    ]).length,
    1
  );
  assert.equal(
    definitionProblems(contexts, [
      job("a.yml", "merge_group"),
      job("b.yml", "merge_group"),
    ]).length,
    2 // two in one family, and none in the pull request family
  );
  assert.equal(definitionProblems(contexts, []).length, 1);
  // Only a merge_group job: pull requests would never receive the check.
  assert.equal(
    definitionProblems(contexts, [job("b.yml", "merge_group")]).length,
    1
  );
});

test("every workflow's jobs section is read under the strict grammar", () => {
  const problems = workflowFiles().flatMap(
    ({ name, text }) => readJobs(name, text).problems
  );
  assert.deepEqual(problems, []);
  assert.ok(workflowFiles().length > 40);
});

test("the strict job reader fails closed on every form it cannot classify", () => {
  const wf = (jobs) => `on:\n  pull_request:\njobs:\n${jobs}`;
  const ok = "  a:\n    name: CI Success\n    runs-on: x\n";
  assert.deepEqual(readJobs("f.yml", wf(ok)).problems, []);
  assert.deepEqual(
    readJobs("f.yml", wf(`${ok}  b:\n    name: "X" # note\n`)).jobs.map(
      (j) => j.name
    ),
    ["CI Success", "X"]
  );
  const bad = {
    "quoted job id": `${ok}  "evil":\n    name: CI Success\n`,
    "jobs indented 4 spaces":
      "    a:\n      name: CI Success\n  b:\n    name: Y\n",
    "flow job": `${ok}  b: {name: CI Success}\n`,
    "anchor on a job": `${ok}  b: &t\n    name: Y\n`,
    "merge key": `${ok}  b:\n    <<: *t\n`,
    "quoted name key": `${ok}  b:\n    "name": CI Success\n`,
    "space before colon": `${ok}  b:\n    name : CI Success\n`,
    "block scalar name": `${ok}  b:\n    name: |\n      CI Success\n`,
    "anchored name": `${ok}  b:\n    name: &n CI Success\n`,
    "tagged name": `${ok}  b:\n    name: !!str CI Success\n`,
    "alias name": `${ok}  b:\n    name: *n\n`,
    "multi-line name": `${ok}  b:\n    name: CI\n      Success\n`,
    "duplicate name": `${ok}  b:\n    name: X\n    name: Y\n`,
    "dotted job id": `${ok}  b.c:\n    name: Y\n`,
    "escaped name": `${ok}  b:\n    name: "a\\"b"\n`,
    tab: `${ok}  b:\n\tname: Y\n`,
  };
  for (const [label, jobs] of Object.entries(bad)) {
    assert.ok(readJobs("f.yml", wf(jobs)).problems.length > 0, label);
  }
  // Structure around the jobs key.
  const second = `${wf(ok)}jobs:\n  c:\n    name: Z\n`;
  assert.ok(readJobs("f.yml", second).problems.length > 0, "second jobs key");
  assert.ok(
    readJobs("f.yml", `${wf(ok)}---\njobs:\n  c:\n`).problems.length > 0,
    "second document"
  );
  assert.ok(
    readJobs("f.yml", "on: push\njobs: {a: {name: X}}\n").problems.length > 0,
    "flow jobs"
  );
  assert.ok(
    readJobs("f.yml", `on: push\n"jobs":\n  a:\n    name: X\n`).problems
      .length > 0,
    "quoted jobs"
  );
  assert.ok(readJobs("f.yml", "on: push\n").problems.length > 0, "no jobs");
  // A comment in column 0 inside jobs does not end the scan early.
  const comment =
    "  a:\n    name: CI Success\n# note\n  b:\n    name: CI Success\n";
  assert.deepEqual(
    readJobs("f.yml", wf(comment)).jobs.map((j) => j.name),
    ["CI Success", "CI Success"]
  );
  assert.deepEqual(readJobs("f.yml", `---\n${wf(ok)}`).problems, []);
});

test("an on: scalar followed by an indented line is not read", () => {
  assert.equal(
    triggerFamily("on: merge_group\n  pull_request\njobs:\n"),
    "events"
  );
  assert.equal(triggerFamily("on: merge_group\njobs:\n"), "merge_group");
});

test("hidden line breaks and control characters fail the file", () => {
  const ok =
    "on:\n  pull_request:\njobs:\n  a:\n    name: X\n    steps:\n      - run: x";
  assert.deepEqual(readJobs("f.yml", ok).problems, []);
  assert.deepEqual(readJobs("f.yml", ok.replaceAll("\n", "\r\n")).problems, []);
  const evil = (breaker) =>
    `${ok}${breaker}  evil:${breaker}    name: CI Success\n`;
  for (const breaker of ["\r", "\u0085", "\u2028", "\u2029"]) {
    assert.ok(
      readJobs("f.yml", evil(breaker)).problems.length > 0,
      JSON.stringify(breaker)
    );
    assert.ok(
      readJobs("f.yml", `${ok}\n# c${breaker}d\n`).problems.length > 0,
      `comment ${JSON.stringify(breaker)}`
    );
  }
  for (const char of [
    "\u0000",
    "\u000B",
    "\u000C",
    "\u001B",
    "\u007F",
    "\u0080",
    "\uFEFF",
  ]) {
    assert.ok(
      readJobs("f.yml", `${ok}\n# a${char}b\n`).problems.length > 0,
      JSON.stringify(char)
    );
  }
  // Printable non-ASCII (an emoji, a dash) is fine.
  assert.deepEqual(
    readJobs("f.yml", `${ok}\n# \u2014 \u{1F680}\n`).problems,
    []
  );
});

test("expression job names that could complete a required check fail the file", () => {
  const wf = (name) => `on:\n  pull_request:\njobs:\n  a:\n    name: ${name}\n`;
  const contexts = ["CI Success", "Build Web Apps"];
  for (const name of [
    "@{{ 'CI Success' }}",
    "@{{ matrix.n }}",
    "CI @{{ matrix.n }}",
    "Build @{{ matrix.n }}",
    '"@{{ matrix.n }}"',
  ]) {
    assert.ok(
      readJobs("f.yml", wf(name.replaceAll("@{{", EXPRESSION_OPEN)), contexts)
        .problems.length > 0,
      name
    );
  }
  // A literal prefix that no required check starts with cannot complete one.
  for (const name of [
    "Scan @{{ matrix.n }}",
    "pnpm audit (@{{ matrix.ref }})",
  ]) {
    assert.deepEqual(
      readJobs("f.yml", wf(name.replaceAll("@{{", EXPRESSION_OPEN)), contexts)
        .problems,
      [],
      name
    );
  }
});

test("empty and null job names fail the file", () => {
  const wf = (name) => `on:\n  pull_request:\njobs:\n  a:\n    name: ${name}\n`;
  for (const name of [
    '""',
    "''",
    "~",
    "null",
    "Null",
    "NULL",
    '" "',
    "''  # none",
  ]) {
    assert.ok(readJobs("f.yml", wf(name), []).problems.length > 0, name);
  }
  assert.ok(
    readJobs("f.yml", "on:\n  pull_request:\njobs:\n  a:\n    name:\n", [])
      .problems.length > 0
  );
  assert.deepEqual(readJobs("f.yml", wf("nullable"), []).problems, []);
});

test("whitespace around a job name fails, and the expression allow-list pins the text", () => {
  const wf = (name) => `on:\n  pull_request:\njobs:\n  a:\n    name: ${name}\n`;
  const contexts = ["CI Success"];
  for (const name of [
    '" CI Success"',
    '"CI Success "',
    "\" @{{ 'CI Success' }}\"",
  ]) {
    assert.ok(
      readJobs("f.yml", wf(name.replaceAll("@{{", EXPRESSION_OPEN)), contexts)
        .problems.length > 0,
      name
    );
  }
  const build = (name) =>
    `on:\n  push:\njobs:\n  build:\n    name: ${name.replaceAll("@{{", EXPRESSION_OPEN)}\n`;
  const contextsWithBuild = ["Build Web Apps"];
  assert.deepEqual(
    readJobs(
      "build-web-images.yml",
      build("Build @{{ matrix.image }}"),
      contextsWithBuild
    ).problems,
    []
  );
  for (const name of [
    "@{{ 'Build Web Apps' }}",
    "Build @{{ matrix.other }}",
    '"Build @{{ matrix.image }} "',
  ]) {
    assert.ok(
      readJobs("build-web-images.yml", build(name), contextsWithBuild).problems
        .length > 0,
      name
    );
  }
});
