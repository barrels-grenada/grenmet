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
// Rows: LANDS   the merge result is sound as it is
//               (checks and reviews are not looked at)
//       JOIN    nothing is stale, but land.mjs refuses until the branch joins dev
//       REPAIR  the merge result is broken; the reason follows
//       IN      the base already has it
// Exit codes: 0 every row is LANDS or IN, 1 at least one needs work, 2 usage or
// git error.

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
const SHORT_SHA = 9;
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

/** A pull request number or a ref, as a label and a commit. */
export function resolve(cwd, name, fetch) {
  const number = PULL_NUMBER.exec(name)?.groups.number;
  if (!number)
    return {
      label: name,
      sha: must(cwd, ["rev-parse", "--verify", `${name}^{commit}`]),
    };
  if (!fetch)
    throw new Error(`#${number} has to be fetched; leave out --no-fetch`);
  // Asked by name and fetched by sha: another fetch in the same clone rewrites
  // FETCH_HEAD, so reading that file could give a different pull request.
  // ls-remote also matches a branch whose name ends the same way.
  const ref = `refs/pull/${number}/head`;
  const sha = must(cwd, ["ls-remote", "origin", ref])
    .split("\n")
    .map((line) => line.split("\t"))
    .find(([, name]) => name === ref)?.[0];
  if (!sha) throw new Error(`#${number} is not a pull request on origin`);
  must(cwd, ["fetch", "-q", "origin", sha]);
  return { label: `#${number}`, number, sha };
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
 * The states to compare both sides with. After an earlier part of a stack lands,
 * they share two merge bases (dev as it was, and that part); the merge of the two is
 * what both histories hold, as in git's own recursive merge. When that is not a
 * clean answer every merge base is returned, and a change since any of them counts.
 */
function commonStarts(cwd, base, head) {
  const bases = must(cwd, ["merge-base", "--all", base, head]).split("\n");
  if (bases.length !== 2) return bases;
  const merged = git(cwd, ["merge-tree", "--write-tree", ...bases]);
  return merged.ok ? [merged.out.split("\n")[0]] : bases;
}

/** Generated files both sides changed since `start`, or null. */
export function staleCopies({ base, cwd = process.cwd(), head, start }) {
  const changed = (side) =>
    must(cwd, ["diff", "--name-only", "--no-renames", start, side]).split("\n");
  return generatedOverlap(changed(base), changed(head));
}

/**
 * land.mjs looks at one merge base. With two it can refuse a head that is fine
 * (JOIN) or accept one that is stale (REPAIR), so both answers are checked here.
 */
function judge(cwd, { base, head, number, starts }) {
  const problem = mergeResultProblem({ base, cwd, fetch: false, head, number });
  if (problem && !STALE_COPIES.test(problem))
    return { problem, state: "REPAIR" };
  let stale = null;
  for (const start of starts) stale ??= staleCopies({ base, cwd, head, start });
  if (!stale) return { problem, state: problem ? "JOIN" : "LANDS" };
  if (!problem && starts.length > 1)
    return {
      problem:
        "the two sides have no single starting point, so it is unclear whether generated files are stale; join dev and run the generators",
      state: "REPAIR",
    };
  return {
    problem:
      problem ||
      `both sides changed generated files (${stale.pr[0]} here, ${stale.dev[0]} on the other side) and land.mjs does not see it; join dev and run the generators`,
    state: "REPAIR",
  };
}

const isAncestor = (cwd, older, newer) =>
  git(cwd, ["merge-base", "--is-ancestor", older, newer]).ok;

/**
 * One row per name, in order. JOIN marks a row that would merge correctly, while
 * land.mjs still refuses it because it looks at one merge base only.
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
      rows.push({ ...item, contains, lines: 0, problem: "", state: "IN" });
      continue;
    }
    const starts = commonStarts(cwd, current, item.sha);
    const lines = handWrittenLines(
      must(cwd, ["diff", "--numstat", "--no-renames", starts[0], item.sha])
    );
    const { problem, state } = judge(cwd, {
      base: current,
      head: item.sha,
      number: item.number,
      starts,
    });
    rows.push({ ...item, contains, lines, problem, state });
    // A row that needs work lands later than planned: the next one is tried
    // without it, so that one problem does not hide the others.
    if (state === "REPAIR") continue;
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
  const start = `${row.state.padEnd(7)} ${row.label} (${row.sha.slice(0, SHORT_SHA)})`;
  const contains =
    row.contains.length > 0 ? `; contains ${row.contains.join(", ")}` : "";
  if (row.state === "IN") return `${start}: already there${contains}`;
  const size = `${start}: ${row.lines} hand-written lines${contains}`;
  if (row.state === "JOIN")
    return `${size}; nothing is stale, but land.mjs refuses it until the branch joins dev (merge-dev.mjs)`;
  if (row.state === "LANDS") return size;
  // The problem text names the rehearsal commit; the reader knows it as the base.
  const problem = row.problem.replaceAll(/\b[0-9a-f]{40}\b/gu, (sha) =>
    sha === row.sha ? row.label : `${base} and the rows above`
  );
  return `${size}; ${problem}`;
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
    process.exitCode = rows.every(
      (row) => row.state === "LANDS" || row.state === "IN"
    )
      ? 0
      : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = EXIT_ERROR;
  }
}
