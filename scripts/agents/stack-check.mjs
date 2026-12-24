#!/usr/bin/env node
// Would these pull requests land on dev one after another? Rehearses the landing
// order with real git merges, before anything enters the merge queue.
//
//   node scripts/agents/stack-check.mjs 4927 4885 4930     # pull requests, in landing order
//   node scripts/agents/stack-check.mjs origin/feat/x HEAD # or any refs
//   --base <ref>   start from another commit (default origin/dev)
//   --no-fetch     use the commits this clone already has
//
// land.mjs asks the same question for one pull request at the moment it merges
// (merge-result.mjs). This asks it for the whole order at once: each merge is made
// on top of the one before, so the third row says what happens after the first two
// have landed. It also names the earlier pull requests a head already contains, and
// counts its hand-written lines.
//
// GitHub's own "conflicting" label can lag behind or differ; a clean row here means
// git itself merges the two commits. Nothing is checked out, pushed or merged: the
// rehearsal commits are loose objects that no branch points at.
//
// Exit codes: 0 every row lands, 1 at least one needs work, 2 usage or git error.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  generatedOverlap,
  isGeneratedPath,
  mergeResultProblem,
} from "./merge-result.mjs";

const EXIT_ERROR = 2;
const PULL_NUMBER = /^#?(?<number>\d{1,6})$/u;
const LOCKFILE = /(?:^|\/)(?:pnpm-lock\.yaml|uv\.lock)$/u;
const STALE_COPIES = /both changed generated files since their merge base/u;
const NUMSTAT = /^(?<added>\d+)\t(?<removed>\d+)\t(?<path>.+)$/u;
// The rehearsal commits are never published; a fixed name keeps them working on a
// machine without a git identity.
const REHEARSAL = {
  GIT_AUTHOR_EMAIL: "stack-check@localhost",
  GIT_AUTHOR_NAME: "stack-check",
  GIT_COMMITTER_EMAIL: "stack-check@localhost",
  GIT_COMMITTER_NAME: "stack-check",
};

function git(cwd, args) {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...REHEARSAL },
    maxBuffer: 64 * 1024 * 1024,
  });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: r.stderr };
}

function must(cwd, args) {
  const r = git(cwd, args);
  if (!r.ok) throw new Error(`git ${args[0]} failed: ${(r.err ?? "").trim()}`);
  return r.out;
}

function resolve(cwd, name, fetch) {
  const number = PULL_NUMBER.exec(name)?.groups.number;
  if (!number)
    return {
      label: name,
      sha: must(cwd, ["rev-parse", "--verify", `${name}^{commit}`]),
    };
  if (!fetch)
    throw new Error(`#${number} has to be fetched; leave out --no-fetch`);
  must(cwd, ["fetch", "-q", "origin", `pull/${number}/head`]);
  return {
    label: `#${number}`,
    number,
    sha: must(cwd, ["rev-parse", "FETCH_HEAD"]),
  };
}

/** Added and removed lines, without generated files and lockfiles. */
export function handWrittenLines(numstat) {
  let total = 0;
  for (const line of numstat.split("\n")) {
    const found = NUMSTAT.exec(line)?.groups;
    if (!found || isGeneratedPath(found.path) || LOCKFILE.test(found.path))
      continue;
    total += Number(found.added) + Number(found.removed);
  }
  return total;
}

/**
 * Has `base` a generated change that `head` has not seen, while `head` has its own?
 * After an earlier part of a stack lands, the two share several merge bases (dev as
 * it was, and that part). A path counts as changed only when it differs from every
 * one of them: a file that equals one merge base is already in both histories.
 */
export function unseenGeneratedChange({ base, cwd = process.cwd(), head }) {
  const bases = must(cwd, ["merge-base", "--all", base, head]).split("\n");
  const changed = (side) => {
    const lists = bases.map((from) =>
      must(cwd, ["diff", "--name-only", from, side]).split("\n")
    );
    return lists.reduce((kept, list) => {
      const here = new Set(list);
      return kept.filter((path) => path && here.has(path));
    });
  };
  return generatedOverlap(changed(base), changed(head));
}

const isAncestor = (cwd, older, newer) =>
  git(cwd, ["merge-base", "--is-ancestor", older, newer]).ok;

/**
 * One row per name, in order. `needless` marks a row that lands as it is, while
 * land.mjs still asks to join dev because it looks at one merge base only.
 */
export function rehearse({
  base = "origin/dev",
  cwd = process.cwd(),
  fetch = true,
  names,
}) {
  if (fetch) must(cwd, ["fetch", "-q", "origin", "dev"]);
  let current = must(cwd, ["rev-parse", "--verify", `${base}^{commit}`]);
  const rows = [];
  for (const name of names) {
    const item = resolve(cwd, name, fetch);
    const contains = rows
      .filter((row) => isAncestor(cwd, row.sha, item.sha))
      .map((row) => row.label);
    if (isAncestor(cwd, item.sha, current)) {
      rows.push({ ...item, contains, landed: true, lines: 0, problem: "" });
      continue;
    }
    const lines = handWrittenLines(
      must(cwd, [
        "diff",
        "--numstat",
        "--no-renames",
        `${current}...${item.sha}`,
      ])
    );
    let problem = mergeResultProblem({
      base: current,
      cwd,
      fetch: false,
      head: item.sha,
      number: item.number,
    });
    const needless =
      STALE_COPIES.test(problem) &&
      unseenGeneratedChange({ base: current, cwd, head: item.sha }) === null;
    if (needless) problem = "";
    rows.push({ ...item, contains, landed: false, lines, needless, problem });
    // A row that needs work lands later than planned: the next one is tried
    // without it, so that one problem does not hide the others.
    if (problem) continue;
    const tree = must(cwd, ["merge-tree", "--write-tree", current, item.sha]);
    current = must(cwd, [
      "commit-tree",
      tree.split("\n")[0],
      "-p",
      current,
      "-p",
      item.sha,
      "-m",
      `rehearsal: ${item.label}`,
    ]);
  }
  return rows;
}

export function formatRow(row, base) {
  const contains =
    row.contains.length > 0 ? `; contains ${row.contains.join(", ")}` : "";
  if (row.landed) return `IN      ${row.label}: already there${contains}`;
  const size = `${row.lines} hand-written lines`;
  // The problem text names the rehearsal commit; the reader knows it as the base.
  const problem = row.problem.replaceAll(/\b[0-9a-f]{40}\b/gu, (sha) =>
    sha === row.sha ? row.label : `${base} and the rows above`
  );
  if (row.problem)
    return `REPAIR  ${row.label}: ${size}${contains}; ${problem}`;
  const note = row.needless
    ? "; land.mjs will ask to join dev first, though nothing is stale"
    : "";
  return `LANDS   ${row.label}: ${size}${contains}${note}`;
}

export function parseArgs(argv) {
  const options = { base: "origin/dev", fetch: true, names: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--no-fetch") options.fetch = false;
    else if (argv[i] === "--base" && argv[i + 1]) options.base = argv[++i];
    else if (argv[i].startsWith("-"))
      throw new Error(`Unknown argument: ${argv[i]}`);
    else options.names.push(argv[i]);
  }
  if (options.names.length === 0)
    throw new Error(
      "Usage: stack-check.mjs <pull request or ref>... [--base <ref>] [--no-fetch]"
    );
  return options;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArgs(process.argv.slice(2));
    const rows = rehearse(options);
    for (const row of rows) console.log(formatRow(row, options.base));
    process.exitCode = rows.some((row) => row.problem) ? 1 : 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = EXIT_ERROR;
  }
}
