#!/usr/bin/env node
// Block in the foreground until the checks of a pull request or a commit are
// no longer pending, then print the failures. One process, bounded polling,
// never `gh --watch`.
//
// Usage: node scripts/agents/wait-ci.mjs <pr-number|commit-sha>
//          [--repo owner/name] [--minutes N] [--poll-seconds N]
// Exit: 0 all passed, 1 failures, 2 usage, 3 unreadable, 4 timed out.

import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { newestChecks } from "../lib/newest-checks.mjs";
import { GRENMET_REPO } from "../lib/repo.mjs";
import { checkResult } from "./pr-queue.mjs";

const GH_TIMEOUT_MS = 60_000;
const MAX_MINUTES = 120;
const DEFAULT_REPO = GRENMET_REPO;
const MS = 1000;
const MINUTE = 60;
const PR_NUMBER = /^#?\d{1,6}$/u;
const SHA = /^[0-9a-f]{7,40}$/iu;
const HEX_LETTER = /[a-f]/iu;
const MAX_BUFFER = 67_108_864;

export { GH_TIMEOUT_MS, MAX_MINUTES };

export function defaultGh(args) {
  const done = spawnSync("gh", args, {
    encoding: "utf8",
    maxBuffer: MAX_BUFFER,
    timeout: GH_TIMEOUT_MS,
  });
  return { status: done.status ?? 1, stdout: done.stdout ?? "" };
}

export function parseArgs(argv) {
  const out = { minutes: 30, poll: 30, repo: DEFAULT_REPO, target: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--repo") out.repo = argv[++i];
    else if (arg === "--minutes") out.minutes = Number(argv[++i]);
    else if (arg === "--poll-seconds") out.poll = Number(argv[++i]);
    else if (out.target === null && (PR_NUMBER.test(arg) || SHA.test(arg)))
      out.target = arg.replace("#", "");
    else return { error: `unknown argument ${arg}` };
  }
  if (
    !(out.target && out.repo && Number.isFinite(out.minutes)) ||
    out.minutes <= 0 ||
    out.minutes > MAX_MINUTES ||
    !Number.isFinite(out.poll) ||
    out.poll <= 0
  )
    return {
      error:
        "usage: wait-ci.mjs <pr|sha> [--repo r] [--minutes N] [--poll-seconds N]",
    };
  out.kind =
    PR_NUMBER.test(out.target) &&
    out.target.length < 7 &&
    !HEX_LETTER.test(out.target)
      ? "pr"
      : "sha";
  return out;
}

/** Checks as rollup-shaped objects, or null when gh could not be read. */
export function readChecks(gh, args) {
  if (args.kind === "pr") {
    const view = gh([
      "pr",
      "view",
      args.target,
      "--repo",
      args.repo,
      "--json",
      "statusCheckRollup",
    ]);
    if (view.status !== 0) return null;
    try {
      return JSON.parse(view.stdout).statusCheckRollup ?? [];
    } catch {
      return null;
    }
  }
  const runs = gh([
    "api",
    `repos/${args.repo}/commits/${args.target}/check-runs`,
    "--paginate",
    "--jq",
    '.check_runs[] | "\\(.name)\\t\\(.status)\\t\\(.conclusion // "")"',
  ]);
  const statuses = gh([
    "api",
    `repos/${args.repo}/commits/${args.target}/status`,
    "--jq",
    '.statuses[] | "\\(.context)\\t\\(.state)"',
  ]);
  if (runs.status !== 0 || statuses.status !== 0) return null;
  const list = [];
  for (const line of runs.stdout.split("\n").filter(Boolean)) {
    const [name, status, conclusion] = line.split("\t");
    list.push({
      __typename: "CheckRun",
      conclusion: conclusion.toUpperCase(),
      name,
      status: status.toUpperCase(),
    });
  }
  for (const line of statuses.stdout.split("\n").filter(Boolean)) {
    const [context, state] = line.split("\t");
    list.push({
      __typename: "StatusContext",
      context,
      state: state.toUpperCase(),
    });
  }
  return list;
}

export function run(
  argv,
  {
    gh = defaultGh,
    now = Date.now,
    wait = (ms) =>
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
    out = (l) => console.log(l),
  } = {}
) {
  const args = parseArgs(argv);
  if (args.error) {
    console.error(args.error);
    return 2;
  }
  const deadline = now() + args.minutes * MINUTE * MS;
  while (true) {
    const checks = readChecks(gh, args);
    if (checks === null) {
      out(`wait-ci: could not read checks for ${args.target}`);
      return 3;
    }
    const results = newestChecks(checks).map((c) => ({ c, r: checkResult(c) }));
    const pending = results.filter((x) => x.r === "pending").length;
    if (results.length > 0 && pending === 0) {
      const failed = results.filter((x) => x.r === "fail");
      for (const { c } of failed) out(`FAIL ${c.name ?? c.context}`);
      out(
        `wait-ci: ${results.length - failed.length} ok, ${failed.length} failed`
      );
      return failed.length > 0 ? 1 : 0;
    }
    if (now() >= deadline) {
      out(
        `wait-ci: timed out after ${args.minutes} min with ${pending} pending`
      );
      return 4;
    }
    wait(args.poll * MS);
  }
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
)
  process.exit(run(process.argv.slice(2)));
