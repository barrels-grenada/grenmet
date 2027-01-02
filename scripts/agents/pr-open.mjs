#!/usr/bin/env node
// Opens (or re-labels) a PR with the lines the merge gate needs, so a gate
// round is not spent on them: the risk label computed by risk-tier.mjs, an
// `Author: <family>` line, the attribution footer and a non-empty test plan.
// Reuses the gate's own parsing (authorFamily, stripComments) and
// the risk-tier rules (riskTier, prRiskTier); every GitHub call goes through gh.
//
// Usage: node scripts/agents/pr-open.mjs --title <t> [--body-file <file>|-]
//          [--label <name>]... [--base dev] [--author claude|codex] [--draft]
//          [--over-limit <reason>] [--large <reason>] [--dry-run]
//        node scripts/agents/pr-open.mjs --update <pr> [--dry-run]
// The body comes from --body-file, or from stdin when the file is `-` or absent.
// --update <pr> recomputes the tier from the PR's current files and swaps the
// risk:* label when it changed (a dev merge can change a PR's tier).
// Limit on unfinished work (docs/scrum.md): with OPEN_LIMIT pull requests open
// into the base, drafts included, Dependabot and forks left out, a new one is
// refused. --over-limit "<reason>" opens it anyway and writes the reason in the
// public body: one plain line, no weakness described. The count is best effort:
// two sessions at the same moment can both pass. --dry-run skips the open count.
// Every create, including --draft and --dry-run, counts hand-written lines:
// added plus deleted, without tests, Markdown, data, generated files and files
// that git treats as binary. It is a planning aid, not a security limit.
// Above SIZE_LIMIT, split the change or use --large "<reason>" (same rules as
// --over-limit). Dry runs print the size. Drafts stay open as drafts.
// Test plan: a heading or bold label "Test plan", "Tests", "Testing" or "Gates"
// followed by at least one real line (not empty, TBD, TODO, N/A or none).
// Decisions: a "Decisions not in the ask" section lists the choices of taste or
// design the task did not settle, with the other options, or says "None".
// Exit codes: 0 done, 2 bad arguments or a refused body, 1 git or gh failed.

import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { basename } from "node:path/posix";
import { fileURLToPath } from "node:url";
import { prRiskTier, riskTier } from "../guardrails/risk-tier.mjs";
import { GRENMET_REPO } from "../lib/repo.mjs";
import { isGenerated } from "./merge-dev.mjs";
import { isGeneratedPath } from "./merge-result.mjs";
import { authorFamily, stripComments } from "./review-gate.mjs";

export const REPO = GRENMET_REPO;
export const FOOTERS = {
  claude: "🤖 Generated with [Claude Code](https://claude.com/claude-code)",
  codex: "Generated with Codex",
};
const FAMILIES = Object.keys(FOOTERS);
/** Open pull requests at which a new one is refused (docs/scrum.md). */
export const OPEN_LIMIT = 12;
export const SIZE_LIMIT = 500;
// gh pages up to this many. Bots and forks are left out after listing, so a
// small number could hide pull requests that count.
const LIST_MAX = "1000";
const REASON_MAX = 300;
// A line break or comment mark could write or hide a line the merge gate reads.
const REASON_UNSAFE = /[\r\n\u2028\u2029`~]|<!|--/u;
const DEPENDABOT = new Set(["app/dependabot", "dependabot[bot]"]);
const EXIT_FAIL = 1;
const EXIT_USAGE = 2;
const VALUE_FLAGS = {
  "--author": "author",
  "--base": "base",
  "--body-file": "bodyFile",
  "--large": "large",
  "--over-limit": "overLimit",
  "--title": "title",
  "--update": "update",
};
const NEWLINES = /\r?\n/u;
const TRAILING_BLANKS = /\s+$/u;
const DIGITS = /^\d+$/u;
const NUMSTAT = /^(\d+|-)\t(\d+|-)\t(.+)$/su;
const TEST_DIR = /(?:^|\/)(?:tests?|e2e|__tests__)\//u;
const TEST_FILE =
  /(?:\.(?:test|spec)\..*|^test_.*\.py|_test\.py|^conftest\.py)$/su;
const GENERATED_NAMES = new Set([
  "next-env.d.ts",
  "pnpm-lock.yaml",
  "skills-lock.json",
  "uv.lock",
]);
// Written by a tool: Payload's files, a compiled lock, notebooks and data files.
const GENERATED_PATH =
  /^apps\/web\/cms\/src\/(?:migrations\/|payload-types\.ts$|.*\/importMap\.js$)|^surface\/api\/requirements\.txt$|\.(?:csv|ipynb|snap|svg)$/su;
// The merge helpers call these generated because they go stale; people write them.
const DB_REVISION = /(?:^|\/)alembic\/versions\//u;
const PATH_CONTROLS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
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
    draft: false,
    dryRun: false,
    large: null,
    labels: [],
    overLimit: null,
    title: null,
    update: null,
  };
  const takes = (index, flag) => {
    const value = argv[index + 1];
    // A forgotten value must not swallow the next flag: "--over-limit --dry-run"
    // would open a live pull request.
    if (value === undefined || value.startsWith("--"))
      throw usageError(`${flag} needs a value`);
    return value;
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--dry-run") opts.dryRun = true;
    else if (flag === "--draft") opts.draft = true;
    else if (flag === "--label") opts.labels.push(takes(i++, flag));
    else if (Object.hasOwn(VALUE_FLAGS, flag))
      opts[VALUE_FLAGS[flag]] = takes(i++, flag);
    else throw usageError(`unknown argument ${flag}`);
  }
  return opts;
}

function validateReason(reason, flag) {
  if (reason === null) return;
  if (isEmptyLine(reason)) throw usageError(`${flag} needs a reason`);
  if (reason.length > REASON_MAX || REASON_UNSAFE.test(reason))
    throw usageError(
      `${flag} takes one plain line of at most ${REASON_MAX} characters`
    );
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
  validateReason(opts.overLimit, "--over-limit");
  validateReason(opts.large, "--large");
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

function countsTowardSize(path) {
  const name = basename(path);
  return !(
    ((isGenerated(path) || isGeneratedPath(path)) && !DB_REVISION.test(path)) ||
    GENERATED_NAMES.has(name) ||
    GENERATED_PATH.test(path) ||
    TEST_DIR.test(path) ||
    TEST_FILE.test(name) ||
    name.endsWith(".md") ||
    name.endsWith(".mdx")
  );
}

/** Count changed lines from git diff --numstat -z --no-renames. */
export function countHandwrittenLines(numstat) {
  const records = numstat.split("\0");
  if (records.pop() !== "") throw new Error("incomplete git diff --numstat");
  const files = [];
  let total = 0;
  for (const record of records) {
    const match = NUMSTAT.exec(record);
    if (!match) throw new Error("invalid git diff --numstat record");
    const [, added, deleted, path] = match;
    if (added === "-" || deleted === "-" || !countsTowardSize(path)) continue;
    const lines = Number(added) + Number(deleted);
    total += lines;
    files.push({ lines, path });
  }
  return { files, total };
}

function withinSize(raw, opts, { files, total }) {
  if (total <= SIZE_LIMIT) return raw;
  if (!opts.large) {
    const largest = files
      .sort((a, b) => b.lines - a.lines)
      .slice(0, 3)
      .map(({ lines, path }) => {
        const safePath = JSON.stringify(path).replace(
          PATH_CONTROLS,
          (char) => `\\u{${char.codePointAt(0).toString(16)}}`
        );
        return `${safePath} (${lines})`;
      })
      .join(", ");
    throw usageError(
      `This change has ${total} hand-written lines (limit ${SIZE_LIMIT}). Largest files: ${largest}. Split the work. If it cannot be split, use --large "<reason>".`
    );
  }
  return `${raw.replace(TRAILING_BLANKS, "")}\n\nLarge change (${total} hand-written lines, plan for ${SIZE_LIMIT}): ${opts.large.trim()}\n`;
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

/** How many pull requests are open into the base, Dependabot and forks apart. */
export function openCount(base, io) {
  const rows = JSON.parse(
    must(
      io.gh([
        "pr",
        "list",
        "--repo",
        REPO,
        "--state",
        "open",
        "--base",
        base,
        "--limit",
        LIST_MAX,
        "--json",
        "number,author,isCrossRepository",
      ]),
      "gh pr list"
    )
  );
  return rows.filter(
    (row) => !(row.isCrossRepository || DEPENDABOT.has(row.author?.login))
  ).length;
}

/** The body, with the reason added when the limit was passed on purpose. */
function withinLimit(raw, opts, io) {
  const open = openCount(opts.base, io);
  if (open < OPEN_LIMIT) return raw;
  if (opts.overLimit === null)
    throw usageError(
      `${open} pull requests are open and the limit is ${OPEN_LIMIT}: finish, review or land one first (pnpm agents:queue). For an incident, a security fix, a repair of dev or staging, or work the owner asked for now, add --over-limit "<reason>"`
    );
  return `${raw.replace(TRAILING_BLANKS, "")}\n\nOver the open pull request limit (${open} open, limit ${OPEN_LIMIT}): ${opts.overLimit.trim()}\n`;
}

export function create(opts, io) {
  const text = io.readBody(opts.bodyFile);
  const problem = testPlanProblem(text) || decisionsProblem(text);
  if (problem) throw usageError(problem);
  const size = countHandwrittenLines(
    must(
      io.git([
        "diff",
        "--numstat",
        "-z",
        "--no-renames",
        "--no-relative",
        `origin/${opts.base}...HEAD`,
      ]),
      "git diff --numstat"
    )
  );
  const sized = withinSize(text, opts, size);
  // A dry run makes no GitHub call, so it skips the open PR limit.
  const raw = opts.dryRun ? sized : withinLimit(sized, opts, io);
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
  if (opts.draft) args.push("--draft");
  args.push("--body-file", "-");
  if (opts.dryRun) {
    io.out(`pr-open: dry run, risk:${tier}, ${size.total} hand-written lines`);
    io.out(`gh ${args.join(" ")}`);
    io.out(body);
    return 0;
  }
  const url = must(io.gh(args, { input: body }), "gh pr create");
  io.out(url.trim());
  if (opts.draft) return 0;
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
