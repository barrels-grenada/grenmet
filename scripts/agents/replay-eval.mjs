#!/usr/bin/env node
// Replay eval (#3275): merged issues replayed against the factory, before and
// after a harness change (AGENTS.md, skills, hooks, models).
//
//   list                          the replay set (docs/agents/benchmarks/replay.json)
//   candidates [--limit N] [--product]
//                                 merged pull requests that look replayable (git only);
//                                 --product looks for API and web tests, not tooling
//   selfcheck <id>                apply the known solution and grade it (offline, free)
//   report <results.json> [--before <label>] [--after <label>]
//                                 pass rate, tokens and wall time per label
//
// Replaying an agent is done by benchmark.mjs, which owns the isolated clone,
// the scrubbed environment and the model flags:
//
//   node scripts/agents/benchmark.mjs run rp-01 --tasks docs/agents/benchmarks/replay.json \
//     --agent claude --tier cheap --label before
//
// Agent runs use plan allowances and are started by hand. Nothing here, and no
// CI job, calls a model: CI only validates the set (replay.test.mjs).

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadTasks, selfCheck } from "./benchmark.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const REPLAY_FILE = join(repoRoot, "docs/agents/benchmarks/replay.json");
const DEFAULT_ROOT = join(process.env.HOME ?? ".", ".cache", "grenmet-bench");
const DEFAULT_LIMIT = 20;
const EXIT_ERROR = 2;
const MERGE_SUBJECT =
  /^Merge pull request #(?<pr>\d+) from \S+\/(?<branch>\S+)$/u;
const TOOLING_TEST = /\.test\.mjs$/u;
const PRODUCT_TEST =
  /^(?:apps\/api\/fastapi\/tests\/(?:.+\/)?test_[^/]+\.py|(?:apps\/(?:web|pwa)|packages)\/.+\.test\.tsx?)$/u;
const ISSUE_IN_BRANCH = /(?<![\d])(?<issue>\d{3,5})(?![\d])/u;
const PERCENT = 100;
const TENTH = 10;

const git = (...args) =>
  spawnSync("git", args, { cwd: repoRoot, encoding: "utf8" });

export function loadReplay(file = REPLAY_FILE) {
  return existsSync(file) ? loadTasks(file) : [];
}

// Merged pull requests on dev whose diff adds or changes test files: the tests
// become the hidden tests, the merge's first parent the start commit. Without
// `product` these are node tests of scripts; with it, API and web tests.
export function candidates({
  limit = DEFAULT_LIMIT,
  known = [],
  product = false,
  ref = "origin/dev",
} = {}) {
  const log = git(
    "log",
    "--first-parent",
    "--merges",
    "--format=%H %P|%s",
    ref
  );
  if (log.status !== 0) throw new Error(`git log failed: ${log.stderr.trim()}`);
  const testFile = product ? PRODUCT_TEST : TOOLING_TEST;
  const seen = new Set(known.map((task) => task.solution));
  // A task may start from a commit inside a pull request, so its number counts too.
  const seenPulls = new Set(known.map((task) => task.pr));
  const found = [];
  for (const line of log.stdout.split("\n").filter(Boolean)) {
    const [head, subject] = line.split("|");
    const [merge, base] = head.split(" ");
    const match = MERGE_SUBJECT.exec(subject);
    if (!(match && base) || seenPulls.has(Number(match.groups.pr))) continue;
    if ([...seen].some((sha) => merge.startsWith(sha))) continue;
    const diff = git("diff", "--name-only", "--end-of-options", base, merge);
    if (diff.status !== 0) continue;
    const files = diff.stdout.split("\n").filter(Boolean);
    const tests = files.filter((file) => testFile.test(file));
    // Only whole test files that exist after the merge, and a diff that
    // is not mostly generated or lockfile churn.
    if (tests.length === 0 || tests.length > 3 || files.length > 12) continue;
    found.push({
      base: base.slice(0, 12),
      branch: match.groups.branch,
      hidden_tests: tests,
      issue: ISSUE_IN_BRANCH.exec(match.groups.branch)?.groups.issue ?? null,
      pr: Number(match.groups.pr),
      solution: merge.slice(0, 12),
    });
    if (found.length >= limit) break;
  }
  return found;
}

const minutesOf = (record) => record.wall_minutes ?? 0;

// Folds a benchmark results.json (records and runs are appended in step) into
// one row per label, for replay tasks only.
export function summarise(data, { prefix = "rp-" } = {}) {
  const rows = new Map();
  const records = data.records ?? [];
  const runs = data.runs ?? [];
  records.forEach((record, index) => {
    if (!String(record.task).startsWith(prefix)) return;
    const details = runs[index]?.details ?? {};
    const label = details.label ?? "unlabelled";
    const row = rows.get(label) ?? {
      label,
      minutes: 0,
      passed: 0,
      runs: 0,
      tasks: new Set(),
      tokens: 0,
    };
    row.runs += 1;
    row.passed += record.verify === "pass" ? 1 : 0;
    row.minutes += minutesOf(record);
    row.tokens += (details.totalInputTokens ?? 0) + (details.outputTokens ?? 0);
    row.tasks.add(record.task);
    rows.set(label, row);
  });
  return [...rows.values()].map((row) => ({
    label: row.label,
    minutes: Math.round(row.minutes * TENTH) / TENTH,
    passRate:
      row.runs === 0 ? 0 : Math.round((row.passed / row.runs) * PERCENT),
    passed: row.passed,
    runs: row.runs,
    tasks: row.tasks.size,
    tokens: row.tokens,
  }));
}

export function compare(rows, before, after) {
  const find = (label) => rows.find((row) => row.label === label);
  const a = find(before);
  const b = find(after);
  if (!(a && b))
    throw new Error(`Need results labelled "${before}" and "${after}"`);
  return {
    before: a,
    after: b,
    delta: {
      minutes: Math.round((b.minutes - a.minutes) * TENTH) / TENTH,
      passRate: b.passRate - a.passRate,
      tokens: b.tokens - a.tokens,
    },
    comparable: a.tasks === b.tasks,
  };
}

export function formatRows(rows) {
  const lines = ["label | tasks | runs | pass rate | tokens | minutes"];
  for (const row of rows)
    lines.push(
      `${row.label} | ${row.tasks} | ${row.runs} | ${row.passRate}% (${row.passed}/${row.runs}) | ${row.tokens} | ${row.minutes}`
    );
  return lines.join("\n");
}

function parse(argv) {
  const [command, first, ...rest] = argv;
  const options = { command, first, limit: DEFAULT_LIMIT, root: DEFAULT_ROOT };
  const list = first?.startsWith("--") ? [first, ...rest] : rest;
  if (first?.startsWith("--")) options.first = undefined;
  for (let i = 0; i < list.length; i++) {
    if (list[i] === "--limit") options.limit = Number(list[++i]);
    else if (list[i] === "--product") options.product = true;
    else if (list[i] === "--before") options.before = list[++i];
    else if (list[i] === "--after") options.after = list[++i];
    else if (list[i] === "--root") options.root = list[++i];
    else throw new Error(`Unknown argument: ${list[i]}`);
  }
  return options;
}

function main() {
  const options = parse(process.argv.slice(2));
  if (options.command === "list") {
    for (const task of loadReplay())
      console.log(
        `${task.id}  #${task.issue ?? "?"}  PR #${task.pr}  ${task.title}`
      );
    return;
  }
  if (options.command === "candidates") {
    console.log(
      JSON.stringify(
        candidates({
          known: loadReplay(),
          limit: options.limit,
          product: options.product,
        }),
        null,
        2
      )
    );
    return;
  }
  if (options.command === "selfcheck") {
    const task = loadReplay().find(
      (candidate) => candidate.id === options.first
    );
    if (!task) throw new Error(`Unknown replay task: ${options.first}`);
    const grade = selfCheck({ root: options.root, task });
    console.log(JSON.stringify(grade, null, 2));
    process.exitCode = grade.passed ? 0 : 1;
    return;
  }
  if (options.command === "report") {
    if (!(options.first && existsSync(options.first)))
      throw new Error(
        "Usage: report <results.json> [--before <label> --after <label>]"
      );
    const rows = summarise(JSON.parse(readFileSync(options.first, "utf8")));
    console.log(formatRows(rows));
    if (options.before && options.after)
      console.log(
        JSON.stringify(compare(rows, options.before, options.after), null, 2)
      );
    return;
  }
  throw new Error("Usage: replay-eval.mjs list|candidates|selfcheck|report");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = EXIT_ERROR;
  }
}
