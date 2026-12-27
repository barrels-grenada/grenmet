#!/usr/bin/env node
// Opens (or re-labels) a PR with the lines the merge gate needs, so a gate
// round is not spent on them: the risk label computed by risk-tier.mjs, an
// `Author: <family>` line, the attribution footer and a non-empty test plan.
// Reuses the gate's own parsing (authorFamily, stripComments) and
// the risk-tier rules (riskTier, prRiskTier); every GitHub call goes through gh.
//
// Usage: node scripts/agents/pr-open.mjs --title <t> [--body-file <file>|-]
//          [--label <name>]... [--base dev] [--author claude|codex] [--dry-run]
//        node scripts/agents/pr-open.mjs --update <pr> [--dry-run]
// The body comes from --body-file, or from stdin when the file is `-` or absent.
// --update <pr> recomputes the tier from the PR's current files and swaps the
// risk:* label when it changed (a dev merge can change a PR's tier).
// Test plan: a heading or bold label "Test plan", "Tests", "Testing" or "Gates"
// followed by at least one real line (not empty, TBD, TODO, N/A or none).
// Decisions: a "Decisions not in the ask" section lists the choices of taste or
// design the task did not settle, with the other options, or says "None".
// Exit codes: 0 done, 2 bad arguments or a refused body, 1 git or gh failed.

import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { prRiskTier, riskTier } from "../guardrails/risk-tier.mjs";
import { GRENMET_REPO } from "../lib/repo.mjs";
import { authorFamily, stripComments } from "./review-gate.mjs";

export const REPO = GRENMET_REPO;
export const FOOTERS = {
  claude: "🤖 Generated with [Claude Code](https://claude.com/claude-code)",
  codex: "Generated with Codex",
};
const FAMILIES = Object.keys(FOOTERS);
const EXIT_FAIL = 1;
const EXIT_USAGE = 2;
const NEWLINES = /\r?\n/u;
const TRAILING_BLANKS = /\s+$/u;
const DIGITS = /^\d+$/u;
const PR_URL = /\/pull\/(\d+)\s*$/mu;
const RISK_NAME = /^risk:(?:low|standard|high)$/iu;
const PLAN_HEADING =
  /^\s{0,3}(?:#{1,6}\s*|[-*]?\s*\*\*)(test plan|tests?|testing|gates)\b[\s*:]*(.*)$/iu;
const DECISIONS_HEADING =
  /^\s{0,3}(?:#{1,6}\s*|[-*]?\s*\*\*)decisions not in the ask\b[^:]*(?::[\s*]*(.*))?$/iu;
const SAYS_NONE = /^[\s>*+-]*none\b/iu;
// A section ends at a "#" heading or a bold label on its own line; a bold label
// inside a bullet ("- **pytest:** 4 pass") is content.
const ANY_HEADING = /^\s{0,3}(?:#{1,6}\s|\*\*[^*]+\*\*:?\s*$)/u;
const BULLET_PREFIX = /^(?:[\s>+-]|\*(?!\*))*/u;
const BOLD_LABEL = /^\*\*[^*]*\*\*:?\s*/u;
// Nothing was run: empty, none, TBD, TODO, N/A or an unticked checkbox.
const PLACEHOLDER = /^(?:(?:none|tbd|todo|n\/a)(?!\w)|\[ \])/iu;

/** True when the line, minus bullet markers and a bold label, says nothing. */
function isEmptyLine(line) {
  const text = line
    .replace(BULLET_PREFIX, "")
    .replace(BOLD_LABEL, "")
    .replace(BULLET_PREFIX, "")
    .replace(TRAILING_BLANKS, "");
  return text === "" || PLACEHOLDER.test(text);
}

export function usageError(message) {
  return Object.assign(new Error(message), { exit: EXIT_USAGE });
}

function readFlags(argv) {
  const opts = {
    author: "claude",
    base: "dev",
    bodyFile: "-",
    dryRun: false,
    labels: [],
    title: null,
    update: null,
  };
  const takes = (index, flag) => {
    const value = argv[index + 1];
    if (value === undefined) throw usageError(`${flag} needs a value`);
    return value;
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--dry-run") opts.dryRun = true;
    else if (flag === "--title") opts.title = takes(i++, flag);
    else if (flag === "--body-file") opts.bodyFile = takes(i++, flag);
    else if (flag === "--base") opts.base = takes(i++, flag);
    else if (flag === "--label") opts.labels.push(takes(i++, flag));
    else if (flag === "--author") opts.author = takes(i++, flag);
    else if (flag === "--update") opts.update = takes(i++, flag);
    else throw usageError(`unknown argument ${flag}`);
  }
  return opts;
}

export function parseArgs(argv) {
  const opts = readFlags(argv);
  if (!FAMILIES.includes(opts.author))
    throw usageError(`--author must be one of ${FAMILIES.join(", ")}`);
  if (opts.update !== null) {
    if (!DIGITS.test(opts.update))
      throw usageError("--update needs a PR number");
  } else if (!opts.title?.trim()) {
    throw usageError("--title is required");
  }
  if (opts.labels.some((label) => label.includes(",")))
    throw usageError("pass one label per --label flag");
  if (opts.labels.some((label) => RISK_NAME.test(label.trim())))
    throw usageError("risk:* labels are computed, do not pass one");
  return opts;
}

const LEVEL = /^\s{0,3}(#+)/u;
const levelOf = (line) => LEVEL.exec(line)?.[1].length ?? 0;

/**
 * The lines of each section `heading` opens: the rest of its line, then below.
 * With `nested`, smaller headings and bold labels stay inside a "#" section.
 */
function sections(body, heading, { nested = false } = {}) {
  const lines = stripComments(body).split(NEWLINES);
  return lines.flatMap((line, index) => {
    const opened = heading.exec(line);
    if (!opened) return [];
    const below = lines.slice(index + 1);
    const level = nested ? levelOf(line) : 0;
    const end = below.findIndex((next) =>
      level > 0
        ? levelOf(next) > 0 && levelOf(next) <= level
        : ANY_HEADING.test(next)
    );
    return [
      [opened.at(-1) ?? "", ...(end === -1 ? below : below.slice(0, end))],
    ];
  });
}

/**
 * Whether the body has a test plan with content. Returns "" when it does,
 * otherwise the reason it was refused.
 */
export function testPlanProblem(body) {
  const plans = sections(body, PLAN_HEADING);
  if (plans.length === 0)
    return 'no test plan: add a "## Test plan" section (or a "Gates:" line) saying what was run';
  return plans.some((lines) => lines.some((line) => !isEmptyLine(line)))
    ? ""
    : "the test plan is empty: say what was run and its result";
}

/**
 * Whether the body says which choices the builder made that nobody asked for.
 * "None" is an answer here; an empty section or TBD is not.
 */
export function decisionsProblem(body) {
  const how =
    'one line each: what was decided, the other options, why this one; or "None"';
  const found = sections(body, DECISIONS_HEADING, { nested: true });
  if (found.length === 0)
    return `no decisions: add a "## Decisions not in the ask" section, ${how}`;
  const answered = found.some((lines) =>
    lines.some((line) => !isEmptyLine(line) || SAYS_NONE.test(line))
  );
  return answered ? "" : `the decisions section is empty: ${how}`;
}

/** The body with the Author line and the footer added when missing. */
export function finishBody(body, family, branch = "") {
  const declared = authorFamily({ body, head: { ref: "" } });
  if (declared && declared !== family)
    throw usageError(
      `the body says Author: ${declared} but --author is ${family}`
    );
  let text = body.replace(TRAILING_BLANKS, "");
  if (!declared) text += `\n\nAuthor: ${family}`;
  if (!text.includes(FOOTERS[family])) text += `\n\n${FOOTERS[family]}`;
  const final = `${text}\n`;
  if (authorFamily({ body: final, head: { ref: branch } }) !== family)
    throw usageError("could not declare the author family in the body");
  return final;
}

function spawnTool(command) {
  return (args, { input } = {}) => {
    const result = spawnSync(command, args, { encoding: "utf8", input });
    return {
      status: result.status ?? EXIT_FAIL,
      stderr: result.stderr ?? "",
      stdout: result.stdout ?? "",
    };
  };
}

const defaultIo = {
  git: spawnTool("git"),
  gh: spawnTool("gh"),
  out: (line) => console.log(line),
  readBody: (path) => readFileSync(path === "-" ? 0 : path, "utf8"),
};

function must(result, what) {
  if (result.status !== 0)
    throw Object.assign(
      new Error(
        `${what} failed: ${result.stderr.trim() || result.stdout.trim()}`
      ),
      { exit: EXIT_FAIL }
    );
  return result.stdout;
}

/** The tier of this branch's diff against origin/<base>, from risk-tier rules. */
export function branchTier(opts, io) {
  const files = must(
    io.git([
      "diff",
      "--name-only",
      "--no-renames",
      `origin/${opts.base}...HEAD`,
    ]),
    "git diff"
  )
    .split(NEWLINES)
    .filter(Boolean);
  return riskTier(files).tier;
}

/** The tier of an open PR from its file list, as the gate computes it. */
export function pullTier(number, io) {
  const pages = JSON.parse(
    must(
      io.gh([
        "api",
        "--paginate",
        "--slurp",
        `repos/${REPO}/pulls/${number}/files`,
      ]),
      "gh api files"
    ) || "[]"
  );
  return prRiskTier(pages).tier;
}

export function create(opts, io) {
  const raw = io.readBody(opts.bodyFile);
  const problem = testPlanProblem(raw) || decisionsProblem(raw);
  if (problem) throw usageError(problem);
  const branch = must(
    io.git(["rev-parse", "--abbrev-ref", "HEAD"]),
    "git rev-parse"
  ).trim();
  const body = finishBody(raw, opts.author, branch);
  const tier = branchTier(opts, io);
  const labels = [...new Set([`risk:${tier}`, ...opts.labels])];
  const args = [
    "pr",
    "create",
    "--repo",
    REPO,
    "--base",
    opts.base,
    "--title",
    opts.title,
  ];
  for (const label of labels) args.push("--label", label);
  args.push("--body-file", "-");
  if (opts.dryRun) {
    io.out(`pr-open: dry run, risk:${tier}`);
    io.out(`gh ${args.join(" ")}`);
    io.out(body);
    return 0;
  }
  const url = must(io.gh(args, { input: body }), "gh pr create");
  io.out(url.trim());
  const number = PR_URL.exec(url)?.[1];
  if (!number) {
    console.error(
      "pr-open: could not read the PR number from gh output; run `gh pr ready <num>` yourself"
    );
    return EXIT_FAIL;
  }
  // A default can open the PR as a draft and a draft cannot merge.
  must(io.gh(["pr", "ready", number, "--repo", REPO]), "gh pr ready");
  return 0;
}

export function update(opts, io) {
  if (opts.dryRun) {
    io.out(
      `pr-open: dry run, would recompute the tier of PR #${opts.update} from its files and swap the risk:* label`
    );
    return 0;
  }
  const tier = pullTier(opts.update, io);
  const view = JSON.parse(
    must(
      io.gh(["pr", "view", opts.update, "--repo", REPO, "--json", "labels"]),
      "gh pr view"
    )
  );
  const names = (view.labels ?? []).map((label) => label.name);
  const wanted = `risk:${tier}`;
  const stale = names.filter((name) => RISK_NAME.test(name) && name !== wanted);
  if (names.includes(wanted) && stale.length === 0) {
    io.out(`pr-open: PR #${opts.update} already has ${wanted}`);
    return 0;
  }
  const args = [
    "pr",
    "edit",
    opts.update,
    "--repo",
    REPO,
    "--add-label",
    wanted,
  ];
  for (const name of stale) args.push("--remove-label", name);
  must(io.gh(args), "gh pr edit");
  io.out(
    `pr-open: PR #${opts.update} relabelled ${stale.join(",") || "none"} -> ${wanted}`
  );
  return 0;
}

export function run(argv, io = defaultIo) {
  try {
    const opts = parseArgs(argv);
    return opts.update === null ? create(opts, io) : update(opts, io);
  } catch (error) {
    console.error(`pr-open: ${error instanceof Error ? error.message : error}`);
    return error?.exit ?? EXIT_FAIL;
  }
}

function invokedDirectly() {
  try {
    return (
      realpathSync(process.argv[1] ?? "") ===
      realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

if (invokedDirectly()) process.exitCode = run(process.argv.slice(2));
