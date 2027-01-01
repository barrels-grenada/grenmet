#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { mergeResultProblem } from "./merge-result.mjs";

const PULL_NUMBER = /^#?(\d+)$/u;
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const REHEARSAL_IDENTITY = {
  GIT_AUTHOR_EMAIL: "stack-check@localhost",
  GIT_AUTHOR_NAME: "stack-check",
  GIT_COMMITTER_EMAIL: "stack-check@localhost",
  GIT_COMMITTER_NAME: "stack-check",
};

function git(cwd, args, options = {}) {
  return spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
}

export function readGit(cwd, args, options) {
  const result = git(cwd, args, options);
  if (result.status !== 0)
    throw new Error(
      `git ${args[0]} failed: ${result.stderr?.toString().trim() || result.error?.message}`
    );
  return result.stdout;
}

function commitAt(cwd, ref) {
  return readGit(cwd, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${ref}^{commit}`,
  ]).trim();
}

export function resolveOrder({ base, cwd, fetch, names }) {
  if (fetch) readGit(cwd, ["fetch", "-q", "origin", "dev"]);
  const start = commitAt(cwd, base);
  const items = names.map((label) => {
    const number = PULL_NUMBER.exec(label)?.[1];
    if (!number) return { label, sha: commitAt(cwd, label) };
    if (!fetch)
      throw new Error(
        `#${number} needs a fetch. Use a local ref with --no-fetch.`
      );
    const ref = `refs/pull/${number}/head`;
    const out = readGit(cwd, ["ls-remote", "--refs", "origin", ref]);
    const [sha, matchedRef] = out.trim().split("\t");
    if (matchedRef !== ref || !OBJECT_ID.test(sha))
      throw new Error(`#${number} has no head on origin`);
    // Pin the fetched object to the head we just read, independently of FETCH_HEAD.
    readGit(cwd, [
      "fetch",
      "-q",
      "--no-tags",
      "--no-write-fetch-head",
      "origin",
      sha,
    ]);
    return { label: `#${number}`, sha };
  });
  return { start, items };
}

export function rehearse({
  cwd = process.cwd(),
  base = "origin/dev",
  fetch = true,
  names,
}) {
  const { start, items } = resolveOrder({ base, cwd, fetch, names });
  let current = start;
  return items.map((item) => {
    const ancestor = git(cwd, [
      "merge-base",
      "--is-ancestor",
      item.sha,
      current,
    ]);
    if (ancestor.status === 0) return { ...item, state: "IN", problem: "" };
    if (ancestor.status !== 1)
      throw new Error(`git merge-base failed: ${ancestor.stderr?.trim()}`);

    const problem = mergeResultProblem({
      base: current,
      cwd,
      fetch: false,
      head: item.sha,
    });
    if (problem) return { ...item, state: "REPAIR", problem };

    const tree = readGit(cwd, [
      "merge-tree",
      "--write-tree",
      current,
      item.sha,
    ]).split("\n")[0];
    // Record both parents for the next merge without changing refs or the checkout.
    current = readGit(
      cwd,
      [
        "-c",
        "commit.gpgSign=false",
        "commit-tree",
        tree,
        "-p",
        current,
        "-p",
        item.sha,
        "-m",
        `rehearsal: ${item.label}`,
      ],
      { env: { ...process.env, ...REHEARSAL_IDENTITY } }
    ).trim();
    return { ...item, state: "LANDS", problem: "" };
  });
}

export function parseArgs(argv, command) {
  const options = { base: "origin/dev", fetch: true, names: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--no-fetch") options.fetch = false;
    else if (arg === "--base" && argv[i + 1] && !argv[i + 1].startsWith("-"))
      options.base = argv[++i];
    else if (arg.startsWith("-"))
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    else options.names.push(arg);
  }
  if (options.names.length === 0)
    throw new Error(
      `Usage: ${command} <pull request or ref>... [--base <ref>] [--no-fetch]`
    );
  return options;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const rows = rehearse(parseArgs(process.argv.slice(2), "stack-check.mjs"));
    for (const { label, sha, state, problem } of rows)
      console.log(
        `${state} ${label} (${sha.slice(0, 9)})${problem ? `: ${problem}` : ""}`
      );
    process.exitCode = rows.some(({ problem }) => problem) ? 1 : 0;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
