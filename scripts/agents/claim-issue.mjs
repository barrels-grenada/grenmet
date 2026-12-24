#!/usr/bin/env node
// Atomic issue claiming for unattended agents. Checking for a label and then
// adding it is a race; creating a git ref is not. Each claim pushes a fresh
// parentless commit to refs/heads/agent-lock/<issue>. A second claimant's commit
// is unrelated, so the remote rejects it as a non-fast-forward: exactly one wins.
// A lock older than --stale-hours (default 24) is replaced with a compare-and-swap
// (force-with-lease against the exact old SHA), so a crashed run cannot block an
// issue forever. A lock whose issue has an open PR is never replaced, and if the
// PR check itself fails the lock is kept.
//
// `beat` renews a lock while the work goes on. Once renewed, a lock is stale after
// 30 minutes without a renewal, so a crashed run frees its issue within the hour.
// A lock that was never renewed keeps the 24 hours. With --every <minutes> it
// goes on by itself, and stops when the agent that started it is gone, when the
// lock is lost, or after 6 hours. Start that as the agent's own background
// command, not with `&`.
//
// Cloud sandboxes can create refs but their remote refuses to delete them, so a
// lock cannot always be released by the run that took it. `sweep` is for a
// maintainer's machine: it deletes the lock of every closed issue.
//
// Usage: node scripts/agents/claim-issue.mjs claim|release <issue> [--remote origin]
//          [--as <name>] [--stale-hours 24] [--no-label]
//        node scripts/agents/claim-issue.mjs beat <issue> --as <name> [--every 10]
//        node scripts/agents/claim-issue.mjs sweep [--dry-run] [--remote origin]
// Exit codes: 0 claimed/released/renewed, 3 held by another or no lock, 2 usage or git error.

import { spawnSync } from "node:child_process";
import { hostname } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { GRENMET_REPO } from "../lib/repo.mjs";

const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const LOCK_PREFIX = "refs/heads/agent-lock/";
const DEFAULT_STALE_HOURS = 24;
const SILENT_HOURS = 0.5;
const MAX_BEAT_HOURS = 6;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const RENEWED = ", renewed";
const HOLDER = /^agent lock for #\d+ by (.+) at \S+$/u;
const PAGE = 100;
const EXIT_CLAIMED_BY_OTHER = 3;
const EXIT_ERROR = 2;
const LABEL = "agent-claimed";
const WHITESPACE = /\s+/u;
const DIGITS = /^\d+$/u;

function git(args, { cwd, env, input } = {}) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env },
    input,
  });
  return {
    status: result.status ?? 1,
    stderr: (result.stderr ?? "").trim(),
    stdout: (result.stdout ?? "").trim(),
  };
}

function must(result, what) {
  if (result.status !== 0) throw new Error(`${what} failed: ${result.stderr}`);
  return result.stdout;
}

const lockRef = (issue) => `${LOCK_PREFIX}${issue}`;

function assertIssue(issue) {
  if (!Number.isInteger(issue) || issue < 1)
    throw new Error("issue must be a positive integer");
}

// A parentless commit that records who claimed the issue and when.
function createLockCommit({ cwd, issue, claimant, now, renewed = false }) {
  must(
    git(["hash-object", "-t", "tree", "-w", "--stdin"], { cwd, input: "" }),
    "writing the empty tree"
  );
  const when = new Date(now).toISOString();
  const identity = {
    GIT_AUTHOR_DATE: when,
    GIT_AUTHOR_EMAIL: "agent-lock@invalid",
    GIT_AUTHOR_NAME: "agent-lock",
    GIT_COMMITTER_DATE: when,
    GIT_COMMITTER_EMAIL: "agent-lock@invalid",
    GIT_COMMITTER_NAME: "agent-lock",
  };
  return must(
    git(
      [
        "commit-tree",
        EMPTY_TREE,
        "-m",
        `agent lock for #${issue} by ${claimant} at ${when}${renewed ? RENEWED : ""}`,
      ],
      { cwd, env: identity }
    ),
    "creating the lock commit"
  );
}

function inspectLock({ cwd, remote, ref }) {
  const listing = must(git(["ls-remote", remote, ref], { cwd }), "ls-remote");
  const sha = listing.split(WHITESPACE)[0];
  if (!sha) return null;
  must(git(["fetch", "--no-tags", remote, ref], { cwd }), "fetching the lock");
  const [seconds, ...subject] = must(
    git(["log", "-1", "--format=%ct %s", "FETCH_HEAD"], { cwd }),
    "reading the lock"
  ).split(" ");
  const text = subject.join(" ");
  const renewed = text.endsWith(RENEWED);
  const heldBy = renewed ? text.slice(0, -RENEWED.length) : text;
  return {
    claimant: HOLDER.exec(heldBy)?.[1],
    heldBy,
    renewed,
    sha,
    time: Number(seconds) * 1000,
  };
}

export function claimLock({
  cwd,
  remote = "origin",
  issue,
  claimant,
  staleHours = DEFAULT_STALE_HOURS,
  now = Date.now(),
  hasOpenPr = () => true,
}) {
  assertIssue(issue);
  const ref = lockRef(issue);
  const sha = createLockCommit({ claimant, cwd, issue, now });
  if (git(["push", remote, `${sha}:${ref}`], { cwd }).status === 0)
    return { claimed: true, stolen: false };

  const existing = inspectLock({ cwd, ref, remote });
  if (!existing) throw new Error("push was rejected but no lock exists");
  const ageHours = (now - existing.time) / HOUR_MS;
  const limitHours = existing.renewed
    ? Math.min(staleHours, SILENT_HOURS)
    : staleHours;
  const refused = {
    ageHours,
    claimed: false,
    heldBy: existing.heldBy,
    limitHours,
  };
  if (ageHours < limitHours) return refused;

  // A lock with an open PR belongs to live work. If we cannot tell, keep it.
  let openPr = true;
  try {
    openPr = hasOpenPr(issue);
  } catch {
    openPr = true;
  }
  if (openPr) return refused;

  // Compare-and-swap: succeeds only if the lock is still the stale one we read.
  const swap = git(
    [
      "push",
      `--force-with-lease=${ref}:${existing.sha}`,
      remote,
      `${sha}:${ref}`,
    ],
    { cwd }
  );
  if (swap.status === 0) return { claimed: true, stolen: true };
  return refused;
}

/**
 * Renews the claimant's own lock. `sha` is the lock this run wrote last: another
 * run may use the same name, so a different lock means this one was taken over.
 */
export function beatLock({
  cwd,
  remote = "origin",
  issue,
  claimant,
  now = Date.now(),
  sha,
}) {
  assertIssue(issue);
  const ref = lockRef(issue);
  const existing = inspectLock({ cwd, ref, remote });
  if (!existing) return { renewed: false };
  const lost = { heldBy: existing.heldBy, renewed: false };
  if (sha ? existing.sha !== sha : existing.claimant !== claimant) return lost;
  const next = createLockCommit({ claimant, cwd, issue, now, renewed: true });
  const swap = git(
    [
      "push",
      `--force-with-lease=${ref}:${existing.sha}`,
      remote,
      `${next}:${ref}`,
    ],
    { cwd }
  );
  if (swap.status === 0) return { renewed: true, sha: next };
  const after = inspectLock({ cwd, ref, remote });
  if (after?.sha === existing.sha)
    throw new Error(`renewing the lock failed: ${swap.stderr}`);
  return { heldBy: after?.heldBy, renewed: false };
}

// The processes above this one. When the agent ends, the chain changes.
function ancestors() {
  const chain = [];
  let pid = process.ppid;
  while (pid > 1) {
    chain.push(pid);
    const ps = spawnSync("ps", ["-o", "ppid=", "-p", String(pid)], {
      encoding: "utf8",
    });
    pid = Number(ps.stdout) || 0;
  }
  return chain.join(" ");
}

/** Renews every `everyMs` until the agent is gone, the lock is lost or time is up. */
export async function keepBeating({
  beat = beatLock,
  chain = ancestors,
  clock = Date.now,
  everyMs,
  wait = sleep,
  ...lock
}) {
  const start = clock();
  const parents = chain();
  let sha;
  while (clock() - start < MAX_BEAT_HOURS * HOUR_MS) {
    if (chain() !== parents) return { reason: "the agent has ended" };
    try {
      const result = beat({ ...lock, now: clock(), sha });
      if (!result.renewed)
        return { lost: true, reason: result.heldBy ?? "no lock" };
      sha = result.sha;
    } catch (error) {
      // Two renewals may fail before the lock counts as silent.
      console.error(`warning: ${error.message}`);
    }
    await wait(everyMs);
  }
  return { reason: `${MAX_BEAT_HOURS}h have passed` };
}

export function releaseLock({ cwd, remote = "origin", issue }) {
  assertIssue(issue);
  const ref = lockRef(issue);
  // `push --delete` on a missing ref exits 0 with only a warning, so look first.
  const listing = must(git(["ls-remote", remote, ref], { cwd }), "ls-remote");
  if (!listing) return { released: false, reason: "absent" };
  const deleted = git(["push", remote, "--delete", ref], { cwd });
  if (deleted.status === 0) return { released: true };
  return { released: false, reason: "refused", detail: deleted.stderr };
}

/** Issue numbers that currently hold a lock ref on the remote. */
export function listLocks({ cwd, remote = "origin" }) {
  const out = must(
    git(["ls-remote", remote, `${LOCK_PREFIX}*`], { cwd }),
    "ls-remote"
  );
  return out
    .split("\n")
    .map((line) => line.split(WHITESPACE)[1]?.slice(LOCK_PREFIX.length))
    .filter((name) => name && DIGITS.test(name))
    .map(Number);
}

// Deletes the lock of every issue `isClosed` says is finished. A lock whose
// issue is still open may belong to a live run or an open PR, so it stays.
export function sweepLocks({ cwd, remote = "origin", isClosed, dryRun }) {
  const swept = [];
  const kept = [];
  const failed = [];
  for (const issue of listLocks({ cwd, remote })) {
    if (!isClosed(issue)) {
      kept.push(issue);
      continue;
    }
    if (dryRun) {
      swept.push(issue);
      continue;
    }
    const result = releaseLock({ cwd, issue, remote });
    (result.released ? swept : failed).push(issue);
  }
  return { failed, kept, swept };
}

function assertBeat({ every }, args) {
  if (!args.includes("--as"))
    throw new Error("beat needs --as with the name the claim used");
  if (every !== undefined && !(every >= 1 && every <= 15))
    throw new Error("--every must be 1 to 15 minutes");
}

function readFlags(options, rest) {
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--remote") options.remote = rest[++i];
    else if (rest[i] === "--as") options.claimant = rest[++i];
    else if (rest[i] === "--every") options.every = Number(rest[++i]);
    else if (rest[i] === "--stale-hours")
      options.staleHours = Number(rest[++i]);
    else if (rest[i] === "--no-label") options.label = false;
    else if (rest[i] === "--dry-run") options.dryRun = true;
    else throw new Error(`Unknown argument: ${rest[i]}`);
  }
  if (!(options.staleHours >= 0))
    throw new Error("--stale-hours must be a number of hours, 0 or more");
}

function parseArgs(argv) {
  const [command, ...tail] = argv;
  const takesIssue = command !== "sweep";
  const [issueText, ...rest] = takesIssue ? tail : [undefined, ...tail];
  const options = {
    claimant: process.env.AGENT_NAME ?? `${hostname()}-${process.pid}`,
    command,
    issue: Number(issueText),
    label: true,
    remote: "origin",
    staleHours: DEFAULT_STALE_HOURS,
  };
  readFlags(options, rest);
  if (!["beat", "claim", "release", "sweep"].includes(command))
    throw new Error(
      "Usage: claim-issue.mjs claim|beat|release <issue> | sweep [options]"
    );
  if (command === "beat") assertBeat(options, rest);
  if (takesIssue) assertIssue(options.issue);
  return options;
}

// The label is a convenience for humans; the lock ref is the source of truth.
function setLabel(issue, add) {
  const flag = add ? "--add-label" : "--remove-label";
  const result = spawnSync(
    "gh",
    ["issue", "edit", String(issue), flag, LABEL],
    {
      encoding: "utf8",
    }
  );
  if (result.status !== 0)
    console.error(`warning: could not update the ${LABEL} label`);
}

function issueIsClosed(issue) {
  const result = spawnSync(
    "gh",
    ["issue", "view", String(issue), "--json", "state", "--jq", ".state"],
    { encoding: "utf8" }
  );
  if (result.status !== 0)
    throw new Error(`could not read issue #${issue} with gh`);
  return result.stdout.trim() === "CLOSED";
}

// True when any open PR refers to the issue: an agent/<n>-* branch, a closing
// reference, or #<n> as a whole token in the title or body.
export function prsMentionIssue(prs, issue) {
  const mention = new RegExp(`#${issue}(?!\\d)`, "u");
  const branch = new RegExp(`^agent/${issue}-`, "u");
  return prs.some(
    (pr) =>
      branch.test(pr.headRefName ?? "") ||
      (pr.closingIssuesReferences ?? []).some((ref) => ref.number === issue) ||
      mention.test(`${pr.title ?? ""}\n${pr.body ?? ""}`)
  );
}

// Reads all open PRs over REST, which a cloud sandbox allows too (`gh pr` is
// refused there). Throws when gh fails so the caller keeps the lock.
function issueHasOpenPr(issue) {
  for (let page = 1; ; page++) {
    const result = spawnSync(
      "gh",
      [
        "api",
        `repos/${GRENMET_REPO}/pulls?state=open&per_page=${PAGE}&page=${page}`,
        "--jq",
        "[.[] | {title, body, headRefName: .head.ref}]",
      ],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
    );
    if (result.status !== 0) throw new Error("could not list PRs with gh");
    const prs = JSON.parse(result.stdout);
    if (prsMentionIssue(prs, issue)) return true;
    if (prs.length < PAGE) return false;
  }
}

function describeRelease(issue, result) {
  if (result.released) return `released #${issue}`;
  if (result.reason === "refused")
    return `could not delete the lock for #${issue}: the remote refused. It expires after ${DEFAULT_STALE_HOURS}h, or a maintainer can run: pnpm agents:sweep`;
  return "no lock to release";
}

async function runBeat({ claimant, every, ...common }) {
  const result = every
    ? await keepBeating({ ...common, claimant, everyMs: every * MINUTE_MS })
    : beatLock({ ...common, claimant });
  if (result.renewed) {
    console.log(`renewed #${common.issue}`);
    return;
  }
  const lost = every ? result.lost : true;
  const why = every ? result.reason : (result.heldBy ?? "no lock");
  console.log(
    lost
      ? `the lock for #${common.issue} is not yours (${why}): stop this work`
      : `stopped renewing #${common.issue}: ${why}`
  );
  if (lost) process.exitCode = EXIT_CLAIMED_BY_OTHER;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const common = { issue: options.issue, remote: options.remote };
  if (options.command === "sweep") {
    const { failed, kept, swept } = sweepLocks({
      dryRun: options.dryRun,
      isClosed: issueIsClosed,
      remote: options.remote,
    });
    const verb = options.dryRun ? "would release" : "released";
    console.log(`${verb}: ${swept.join(", ") || "none"}`);
    console.log(`kept (issue still open): ${kept.join(", ") || "none"}`);
    if (failed.length > 0) {
      console.log(`could not delete: ${failed.join(", ")}`);
      process.exitCode = EXIT_ERROR;
    }
    return;
  }
  if (options.command === "beat") {
    await runBeat({
      ...common,
      claimant: options.claimant,
      every: options.every,
    });
    return;
  }
  if (options.command === "release") {
    const result = releaseLock(common);
    if (options.label) setLabel(options.issue, false);
    console.log(describeRelease(options.issue, result));
    return;
  }
  const result = claimLock({
    ...common,
    claimant: options.claimant,
    hasOpenPr: issueHasOpenPr,
    staleHours: options.staleHours,
  });
  if (!result.claimed) {
    console.log(
      `#${options.issue} is already claimed (${result.heldBy}, ${result.ageHours.toFixed(1)}h ago; taken over only after ${result.limitHours}h with no open PR)`
    );
    process.exitCode = EXIT_CLAIMED_BY_OTHER;
    return;
  }
  if (options.label) setLabel(options.issue, true);
  console.log(
    `${result.stolen ? "took over a stale lock (silent too long, no open PR) for" : "claimed"} #${options.issue}`
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = EXIT_ERROR;
  }
}
