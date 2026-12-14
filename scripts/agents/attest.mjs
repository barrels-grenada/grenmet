#!/usr/bin/env node
// Writes the Security review line for the exact head a reviewer looked at,
// so nobody retypes it after every push (#2401, #2709).
//
// Usage: node scripts/agents/attest.mjs <pr> --reviewer <name>
//          --reviewed-head <40-char sha> [--carry-over] [--dry-run]
//          [--repo owner/name --allow-other-repo]
//
// Also: --kind code writes `Code review: no blocking findings (<reviewer>,
// <sha>)` (default for reviewer code-reviewer); --scope "text" adds a separate
// `Scope of that review: text` paragraph under the line; --verdict findings
// refuses (a line is only for a clean review). The body goes to gh from a
// temp file, and the result is re-parsed with review-lines.mjs.
//
// It replaces every existing `Security review:` line in the PR body with
//   Security review: no open findings (<reviewer>, <sha>)
// alone on its line (appended when the body has none), ONLY when
// --reviewed-head equals the PR's live head. Otherwise it refuses and prints
// both shas.
//
// --carry-over moves a line that is already in the body for an earlier head
// to the live head, only when both commits have the identical tree (an empty
// commit, a reworded message): the reviewed content is byte for byte the
// same. A push that changes any file needs a new review; there is no
// path-based exception.
//
// --carry-from <sha> (#3142) moves a clean review of an earlier head <sha> to
// the live head when the PR's own change is unchanged: every commit after
// <sha> is a two-parent merge from origin/dev and the verbatim patch-id of the
// PR's own diff (merge base with origin/dev .. head) is the same at both
// heads (scripts/agents/review-carry.mjs). It needs the clean review
// record(s) for <sha> among the PR's member comments, posts a carried record
// per clean reviewer for the live head (naming <sha> and the patch-id), and
// moves the Security review line, if the body has one for <sha>. The line
// stays in the plain `(reviewer, sha)` form the merge hook accepts; the
// carry details are in the posted records. Run it in a clone that has both
// heads and origin/dev. Any other difference refuses; any git error refuses.
//
// The body is read again immediately before the write; if anyone changed it
// (or the head moved) since the first read, nothing is written. It writes
// only to this repository (scripts/lib/repo.mjs) unless --allow-other-repo is given with --repo.
//
// It never invents a review: it runs no review and reads no findings. It
// writes only the reviewer and head the caller states, and says so.
//
// Exit codes: 0 written, already current, or dry run; 1 refused;
//             2 usage or GitHub read error; 5 written but not confirmed.

import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  clean,
  DEFAULT_REPO,
  defaultGh,
  quotedLines,
  reviewLineState,
} from "./land.mjs";
import {
  carriedRecordBody,
  cleanRecordsFor,
  defaultGit,
  verifyCarry,
} from "./review-carry.mjs";
import { codeReviews, securityReviews } from "./review-lines.mjs";

export const EXIT = { OK: 0, REFUSED: 1, UNCONFIRMED: 5, USAGE: 2 };
// The review line is for merges into dev; staging and main are the owner's.
const BASE = "dev";
const PULL_FIELDS = "number,state,baseRefName,headRefOid,body";
const FULL_SHA = /^[0-9a-f]{40}$/iu;
const PR_NUMBER = /^[1-9]\d*$/u;
const REPO_SLUG = /^[\w.-]+\/[\w.-]+$/u;
// A role or tool name: no spaces, brackets or commas, so the line always
// matches both the staging gate's and the merge hook's pattern.
const REVIEWER = /^[A-Za-z0-9][\w.-]{0,63}$/u;
const REVIEW_LINE_START = /^[ \t]*security review:/iu;
const LINE_WITH_ENDING = /[^\n]*\n|[^\n]+$/gu;
const LINE_ENDING = /\r?\n$/u;
// Scope text: one line, no parentheses needed, no control characters.
const SCOPE = /^[^\n\r\p{Cc}\u200b-\u200f\u2028\u2029]{1,300}$/u;
// Text that would open a comment or fence and hide the rest of the body.
const SCOPE_HIDES = /--|<!|```|~~~/u;
const SCOPE_START = /^[ \t]*scope of that review:/iu;
const KINDS = {
  code: {
    label: "Code review",
    start: /^[ \t]*code review:/iu,
    verdict: "no blocking findings",
  },
  security: {
    label: "Security review",
    start: REVIEW_LINE_START,
    verdict: "no open findings",
  },
};
const VALUE_FLAGS = new Map([
  ["--kind", "kind"],
  ["--scope", "scope"],
  ["--verdict", "verdict"],
  ["--repo", "repo"],
  ["--reviewed-head", "reviewedHead"],
  ["--carry-from", "carryFrom"],
  ["--reviewer", "reviewer"],
]);
const SWITCHES = new Map([
  ["--allow-other-repo", "allowOtherRepo"],
  ["--carry-over", "carryOver"],
  ["--dry-run", "dryRun"],
]);
const USAGE =
  "Usage: node scripts/agents/attest.mjs <pr> --reviewer <name> --reviewed-head <40-char sha> [--kind security|code] [--verdict clean|findings] [--scope text] [--carry-over] [--carry-from <sha>] [--dry-run] [--repo owner/name --allow-other-repo]";

/** The strict line: `Security review: …` (default) or `Code review: …`. */
export function reviewLine(reviewer, sha, kind = "security") {
  const { label, verdict } = KINDS[kind];
  return `${label}: ${verdict} (${reviewer}, ${sha})`;
}

/** Validates --carry-from and makes it the reviewed head. */
function applyCarryFrom(options) {
  if (options.carryFrom === undefined) return;
  if (options.carryOver || options.reviewedHead !== undefined)
    throw new Error(
      "--carry-from replaces --reviewed-head and --carry-over; give one"
    );
  if (!FULL_SHA.test(options.carryFrom))
    throw new Error("--carry-from takes the full 40-character sha");
  if (options.kind !== "security")
    throw new Error("--carry-from works only for the Security review line");
  options.reviewedHead = options.carryFrom;
}

function readFlags(argv) {
  const options = {
    allowOtherRepo: false,
    carryOver: false,
    dryRun: false,
    repo: DEFAULT_REPO,
  };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (VALUE_FLAGS.has(arg)) options[VALUE_FLAGS.get(arg)] = argv[++index];
    else if (SWITCHES.has(arg)) options[SWITCHES.get(arg)] = true;
    else if (options.number === undefined && PR_NUMBER.test(arg))
      options.number = Number(arg);
    else throw new Error(`unexpected argument '${clean(arg)}'`);
  }
  return options;
}

function checkKindAndScope(options) {
  options.kind ??= options.reviewer === "code-reviewer" ? "code" : "security";
  if (!(options.kind in KINDS))
    throw new Error("--kind takes security or code");
  options.verdict ??= "clean";
  if (!["clean", "findings"].includes(options.verdict))
    throw new Error("--verdict takes clean or findings");
  if (
    options.scope !== undefined &&
    (!SCOPE.test(options.scope) || SCOPE_HIDES.test(options.scope))
  )
    throw new Error(
      "--scope takes one line of plain text (300 characters at most)"
    );
}

export function parseArgs(argv) {
  const options = readFlags(argv);
  if (options.number === undefined)
    throw new Error("a pull request number is needed");
  if (!REVIEWER.test(options.reviewer ?? ""))
    throw new Error(
      "--reviewer takes a role or tool name (letters, digits, '.', '_' or '-'), for example security-reviewer"
    );
  checkKindAndScope(options);
  applyCarryFrom(options);
  if (!FULL_SHA.test(options.reviewedHead ?? ""))
    throw new Error("--reviewed-head takes the full 40-character sha");
  if (!REPO_SLUG.test(options.repo ?? ""))
    throw new Error("--repo takes owner/name");
  if (
    options.repo.toLowerCase() !== DEFAULT_REPO.toLowerCase() &&
    !options.allowOtherRepo
  )
    throw new Error(
      `attest writes only to ${DEFAULT_REPO}; to write to ${options.repo} add --allow-other-repo`
    );
  return {
    ...options,
    carryFrom: options.carryFrom?.toLowerCase(),
    reviewedHead: options.reviewedHead.toLowerCase(),
  };
}

/**
 * The body with exactly one Security review line, the given one: the first
 * existing line is replaced, later ones are removed, and when there is none
 * the line is appended after a blank line. Line endings are kept.
 */
export function rewriteBody(body, line, kind, scope) {
  const start = KINDS[kind ?? "security"].start;
  const scopeLine =
    scope === undefined ? null : `Scope of that review: ${scope.trim()}`;
  const text = String(body ?? "");
  const lines = text.match(LINE_WITH_ENDING) ?? [];
  const quoted = quotedLines(lines);
  const removed = [];
  const kept = [];
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  let placed = false;
  let index = 0;
  while (index < lines.length) {
    const raw = lines[index];
    if (quoted[index] || !start.test(raw)) {
      kept.push(raw);
      index++;
      continue;
    }
    removed.push(raw.replace(LINE_ENDING, "").trim());
    if (!placed) {
      kept.push(line + (LINE_ENDING.exec(raw)?.[0] ?? eol));
      if (scopeLine) kept.push(eol, scopeLine + eol);
    }
    placed = true;
    index++;
    const skipped = scopeParagraphLength(lines, quoted, index);
    if (skipped > 0) {
      removed.push(lines[index + 1].replace(LINE_ENDING, "").trim());
      index += skipped;
    }
  }
  if (placed) return { body: kept.join(""), removed };
  return { body: appendLine(text, eol, line, scopeLine), removed };
}

/**
 * The scope paragraph of a replaced line (a blank line, then "Scope of that
 * review:") goes with it. Returns how many lines to skip, 0 when there is none.
 */
function scopeParagraphLength(lines, quoted, index) {
  const blank = index < lines.length && lines[index].trim() === "";
  const next = blank ? lines[index + 1] : undefined;
  const isScope =
    next !== undefined && !quoted[index + 1] && SCOPE_START.test(next);
  return isScope ? 2 : 0;
}

function appendLine(text, eol, line, scopeLine) {
  const head = text === "" || LINE_ENDING.test(text) ? text : text + eol;
  const tail = scopeLine ? `${eol}${scopeLine}${eol}` : "";
  return `${head}${head === "" ? "" : eol}${line}${eol}${tail}`;
}

function readPull(gh, number, repo) {
  const result = gh([
    "pr",
    "view",
    String(number),
    "--repo",
    repo,
    "--json",
    PULL_FIELDS,
  ]);
  if (result.status !== 0)
    throw new Error(
      `gh pr view failed: ${clean(String(result.stderr).split("\n")[0])}`
    );
  return JSON.parse(result.stdout);
}

function treeOf(gh, repo, sha) {
  const result = gh([
    "api",
    `repos/${repo}/git/commits/${sha}`,
    "--jq",
    ".tree.sha",
  ]);
  const tree = String(result.stdout ?? "").trim();
  return result.status === 0 && FULL_SHA.test(tree) ? tree.toLowerCase() : null;
}

/** Why a line for an earlier head may not move to the live head, or null. */
function carryOverProblem(options, pull, gh) {
  if (options.kind !== "security")
    return "--carry-over works only for Security review lines; review the live head";
  const earlier = reviewLineState(pull.body, options.reviewedHead);
  if (!earlier.present)
    return `the body has no valid Security review line for ${options.reviewedHead} to carry over`;
  if (earlier.reviewer !== options.reviewer)
    return `the line for ${options.reviewedHead} names reviewer '${earlier.reviewer}', not '${options.reviewer}'`;
  const reviewedTree = treeOf(gh, options.repo, options.reviewedHead);
  const liveTree = treeOf(gh, options.repo, pull.headRefOid);
  if (reviewedTree === null || liveTree === null)
    return "GitHub could not give the tree of both commits";
  return reviewedTree === liveTree
    ? null
    : `the two commits have different trees (${reviewedTree} and ${liveTree}): files changed since the review, so this head needs its own review`;
}

function refusal(options, pull, gh) {
  if (pull.state !== "OPEN") return `the PR is ${clean(pull.state)}, not open`;
  if (pull.baseRefName !== BASE)
    return `the base is '${clean(pull.baseRefName)}'; attest only writes on pull requests into ${BASE}`;
  const live = String(pull.headRefOid ?? "").toLowerCase();
  if (!FULL_SHA.test(live)) return "GitHub gave no full head sha";
  if (live === options.reviewedHead) return null;
  if (!options.carryOver)
    return "the reviewed head is not the live head; review the live head (or use --carry-over when only the commit, not the tree, changed)";
  return carryOverProblem(options, { ...pull, headRefOid: live }, gh);
}

function heads(options, pull) {
  return [
    `  reviewed head: ${options.reviewedHead}`,
    `  live head:     ${clean(pull.headRefOid)}`,
  ];
}

function change(removed, line) {
  return [...removed.map((old) => `- ${clean(old, 200)}`), `+ ${line}`];
}

const disclaimer = (options) =>
  `attest ran no review: it records what the caller stated (reviewer ${options.reviewer}, reviewed head ${options.reviewedHead}).`;

function write(options, pull, next, gh) {
  const target = [String(options.number), "--repo", options.repo];
  // Someone else may have edited the body since it was read; writing now
  // would silently undo their edit.
  const now = readPull(gh, options.number, options.repo);
  if (
    String(now.body ?? "") !== String(pull.body ?? "") ||
    String(now.headRefOid).toLowerCase() !== pull.headRefOid
  )
    return {
      exitCode: EXIT.REFUSED,
      lines: [
        "REFUSED: the PR body or head changed while attest was running; nothing was written, run it again",
        `  live head now: ${clean(now.headRefOid)}`,
      ],
    };
  const dir = mkdtempSync(join(tmpdir(), "attest-"));
  const file = join(dir, "body.md");
  let edit;
  try {
    writeFileSync(file, next, { mode: 0o600 });
    edit = gh(["pr", "edit", ...target, "--body-file", file]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
  if (edit.status !== 0)
    return {
      exitCode: EXIT.UNCONFIRMED,
      lines: [`WRITE FAILED: ${clean(String(edit.stderr).split("\n")[0])}`],
    };
  const after = readPull(gh, options.number, options.repo);
  const parse = options.kind === "code" ? codeReviews : securityReviews;
  const parsed = parse(after.body).some(
    (review) =>
      review.sha === pull.headRefOid && review.reviewer === options.reviewer
  );
  const confirmed =
    String(after.headRefOid).toLowerCase() === pull.headRefOid &&
    parsed &&
    (options.kind === "code" ||
      reviewLineState(after.body, pull.headRefOid).present);
  return confirmed
    ? { exitCode: EXIT.OK, lines: [`WROTE the line on PR #${options.number}`] }
    : {
        exitCode: EXIT.UNCONFIRMED,
        lines: [
          "NOT CONFIRMED: after the write the body has no valid line for the live head (the head moved, or the line sits inside a comment)",
          `  live head now: ${clean(after.headRefOid)}`,
        ],
      };
}

function readList(gh, group, number, name, repo) {
  const result = gh([
    "api",
    "--paginate",
    `repos/${repo}/${group}/${number}/${name}`,
    "--jq",
    ".[] | tojson",
  ]);
  if (result.status !== 0)
    throw new Error(
      `gh api ${name} failed: ${clean(String(result.stderr).split("\n")[0])}`
    );
  return String(result.stdout)
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line));
}

/** The live head and the earlier line, or { reason } for a carry that cannot start. */
function carryPrecheck(options, pull) {
  if (pull.state !== "OPEN")
    return { reason: `the PR is ${clean(pull.state)}, not open` };
  if (pull.baseRefName !== BASE)
    return {
      reason: `the base is '${clean(pull.baseRefName)}'; attest only writes on pull requests into ${BASE}`,
    };
  const live = String(pull.headRefOid ?? "").toLowerCase();
  if (!FULL_SHA.test(live)) return { reason: "GitHub gave no full head sha" };
  const earlier = reviewLineState(pull.body, options.carryFrom);
  if (earlier.present && earlier.reviewer !== options.reviewer)
    return {
      reason: `the line for ${options.carryFrom} names reviewer '${earlier.reviewer}', not '${options.reviewer}'`,
    };
  return { earlier, live };
}

/** Posts one carried record per clean reviewer; a failure line, or null. */
function postCarried(gh, options, records, details) {
  const dir = mkdtempSync(join(tmpdir(), "attest-"));
  try {
    for (const record of records) {
      const file = join(dir, `record-${record.kind}-${record.reviewer}.md`);
      writeFileSync(file, carriedRecordBody(record, details), { mode: 0o600 });
      const post = gh([
        "pr",
        "comment",
        String(options.number),
        "--repo",
        options.repo,
        "--body-file",
        file,
      ]);
      if (post.status !== 0)
        return `WRITE FAILED: ${clean(String(post.stderr).split("\n")[0])}`;
    }
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
  return null;
}

/** The whole --carry-from flow; returns an exit code. */
function runCarry(options, { gh, git, log }) {
  const out = [
    `attest PR #${options.number} (${options.repo}) --carry-from ${options.carryFrom}`,
  ];
  const finish = (code, ...more) => {
    log([...out, ...more].join("\n"));
    return code;
  };
  const refuse = (reason) => finish(EXIT.REFUSED, `REFUSED: ${reason}`);
  const pull = readPull(gh, options.number, options.repo);
  const early = carryPrecheck(options, pull);
  if (early.reason) return refuse(early.reason);
  const { earlier, live } = early;
  const carry = verifyCarry(git, { from: options.carryFrom, to: live });
  if (!carry.ok) return refuse(carry.reason);
  const found = cleanRecordsFor(
    [
      ...readList(gh, "issues", options.number, "comments", options.repo),
      ...readList(gh, "pulls", options.number, "reviews", options.repo),
    ],
    options.carryFrom,
    options.reviewer,
    carry.merges
  );
  if (found.reason) return refuse(found.reason);
  out.push(
    `Carry: ${options.carryFrom} -> ${live}; ${carry.merges.length} merge commit(s) from dev; patch-id ${carry.patchId} identical.`,
    disclaimer(options)
  );
  const line = reviewLine(options.reviewer, live, "security");
  const next = earlier.present
    ? rewriteBody(pull.body, line, "security").body
    : String(pull.body ?? "");
  out.push(
    earlier.present
      ? `+ ${line}`
      : `The body has no Security review line for ${options.carryFrom}; only the review records are carried.`
  );
  if (options.dryRun) return finish(EXIT.OK, "DRY RUN: nothing was written");
  const now = readPull(gh, options.number, options.repo);
  if (
    String(now.body ?? "") !== String(pull.body ?? "") ||
    String(now.headRefOid).toLowerCase() !== live
  )
    return refuse(
      "the PR body or head changed while attest was running; nothing was written, run it again"
    );
  const failed = postCarried(gh, options, found.records, {
    ...carry,
    from: options.carryFrom,
    to: live,
  });
  if (failed) return finish(EXIT.UNCONFIRMED, failed);
  if (!earlier.present)
    return finish(
      EXIT.OK,
      `WROTE ${found.records.length} carried review record(s) on PR #${options.number}`
    );
  const result = write(options, { ...pull, headRefOid: live }, next, gh);
  return finish(
    result.exitCode,
    ...result.lines,
    `Carried records posted: ${found.records.length}`
  );
}

export function run(
  argv,
  { gh = defaultGh, git = defaultGit, log = console.log } = {}
) {
  const options = parseArgs(argv);
  if (options.carryFrom !== undefined && options.verdict === "clean")
    return runCarry(options, { gh, git, log });
  if (options.verdict !== "clean") {
    log(
      `attest PR #${options.number}\nREFUSED: the verdict is '${options.verdict}'; a line is written only for a clean review. Fix the findings and review again.`
    );
    return EXIT.REFUSED;
  }
  const pull = readPull(gh, options.number, options.repo);
  const problem = refusal(options, pull, gh);
  const out = [`attest PR #${options.number} (${options.repo})`];
  if (problem) {
    log([...out, `REFUSED: ${problem}`, ...heads(options, pull)].join("\n"));
    return EXIT.REFUSED;
  }
  const head = pull.headRefOid.toLowerCase();
  const line = reviewLine(options.reviewer, head, options.kind);
  const { body: next, removed } = rewriteBody(
    pull.body,
    line,
    options.kind,
    options.scope
  );
  if (head !== options.reviewedHead)
    out.push(
      `Carry-over: ${options.reviewedHead} and ${head} have the identical tree.`
    );
  if (options.repo.toLowerCase() !== DEFAULT_REPO.toLowerCase())
    out.push(
      `Writing outside ${DEFAULT_REPO} because --allow-other-repo was given.`
    );
  out.push(disclaimer(options));
  if (next === String(pull.body ?? "")) {
    log([...out, `ALREADY CURRENT: ${line}`].join("\n"));
    return EXIT.OK;
  }
  out.push(
    ...change(
      removed,
      options.scope === undefined
        ? line
        : `${line}\n+ Scope of that review: ${clean(options.scope, 300)}`
    )
  );
  if (options.dryRun) {
    log([...out, "DRY RUN: nothing was written"].join("\n"));
    return EXIT.OK;
  }
  const result = write(options, { ...pull, headRefOid: head }, next, gh);
  log([...out, ...result.lines].join("\n"));
  return result.exitCode;
}

/** True when this file is the entry point, also when run through a symlink. */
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

if (invokedDirectly()) {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (error) {
    console.error(`attest: ${error instanceof Error ? error.message : error}`);
    console.error(USAGE);
    process.exitCode = EXIT.USAGE;
  }
}
