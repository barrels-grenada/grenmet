#!/usr/bin/env node
// Which open pull requests into dev have green checks and still no review of
// their head? Run it on a schedule or before handing out work, and start the
// reviewers it names; the longest waiting PR comes first.
//
// Usage: node scripts/agents/review-needed.mjs [--json]
//
// Drafts are listed too: a cloud session opens its PR as a draft and cannot
// clear that, so skipping drafts leaves finished work without a reviewer. Held
// PRs (review-worker.mjs), forks and PRs of bots are left out. A reviewer who
// answered for this head, clean or not, is not asked again: open findings are
// the author's turn.
//
// Reads only, through REST `gh api`, so it also runs in a cloud session. It
// starts no reviewer and calls no model. Exit: 0 list printed (maybe empty),
// 1 a PR could not be read, 2 usage or no list from GitHub.

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { clean } from "./land.mjs";
import { FACTORY_LOGIN } from "./land-ready-checks.mjs";
import {
  checkCi,
  loadPull,
  makeApi,
  REPO,
  reviewersFor,
  riskLabel,
} from "./review-gate.mjs";
import { reviewHold } from "./review-worker.mjs";

const REVIEWERS = ["code-reviewer", "security-reviewer"];
const HOUR_MS = 3_600_000;
const TITLE_LIMIT = 60;

/** When the newest check of the head finished; null while none has. */
function greenSince(data) {
  const ends = data.checkRuns
    .map((check) => Date.parse(check.completed_at ?? ""))
    .filter(Number.isFinite);
  return ends.length > 0 ? Math.max(...ends) : null;
}

/** The open request for one PR's data, or null when no review is due. */
export function reviewRequest(data, now) {
  if (checkCi(data).status !== "PASS") return null;
  const answered = reviewersFor(data);
  const missing = REVIEWERS.filter((role) => !answered.includes(role));
  if (missing.length === 0) return null;
  const since = greenSince(data);
  return {
    head: data.head,
    hours: since === null ? 0 : Math.max(0, (now - since) / HOUR_MS),
    missing,
    number: data.number,
    // The opposing model family is asked by hand (docs/agents/workflow.md).
    opposing: riskLabel(data.pull.labels ?? []) === "high",
    title: clean(data.pull.title, TITLE_LIMIT),
  };
}

function isCandidate(pull, now) {
  return (
    pull.head?.repo?.full_name === REPO &&
    // The factory's own App opens pull requests too; other bots update packages.
    (pull.user?.type !== "Bot" || pull.user.login === FACTORY_LOGIN) &&
    reviewHold(pull, now) === null
  );
}

function line(request) {
  const also = request.opposing ? ", then the opposing review" : "";
  return `#${request.number} ${request.head} needs ${request.missing.join(" and ")}${also}; checks green for ${request.hours.toFixed(1)} h (${request.title})`;
}

export function run(
  argv,
  { api = makeApi(), load = loadPull, log = console.log, now = Date.now } = {}
) {
  const asJson = argv[0] === "--json";
  if (argv.length > (asJson ? 1 : 0))
    throw new Error("unexpected argument; the only one is --json");
  const pulls = api(`repos/${REPO}/pulls?state=open&base=dev&per_page=100`, {
    paginate: true,
  });
  const requests = [];
  const unread = [];
  for (const pull of pulls.filter((entry) => isCandidate(entry, now()))) {
    try {
      const request = reviewRequest(load(pull.number, api), now());
      if (request) requests.push(request);
    } catch (error) {
      unread.push({ number: pull.number, why: clean(error.message) });
    }
  }
  requests.sort((a, b) => b.hours - a.hours);
  if (asJson) log(JSON.stringify({ requests, unread }, null, 2));
  else {
    for (const request of requests) log(line(request));
    for (const { number, why } of unread) log(`#${number} not read: ${why}`);
    if (requests.length + unread.length === 0)
      log("No open pull request waits for a first review of its head.");
  }
  return unread.length > 0 ? 1 : 0;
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

if (invokedDirectly()) {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (error) {
    console.error(`review-needed: ${clean(error.message)}`);
    console.error("Usage: node scripts/agents/review-needed.mjs [--json]");
    process.exitCode = 2;
  }
}
