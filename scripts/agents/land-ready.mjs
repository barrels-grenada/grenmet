#!/usr/bin/env node
// Puts finished pull requests into dev's merge queue, so a reviewed and green
// one does not wait until somebody looks. It decides nothing itself: land.mjs
// gives the verdict, runs the review gate and issues the pinned merge command.
//
// Usage: node scripts/agents/land-ready.mjs [--apply] [--max N]
//
// Without --apply it only prints one line per open PR into dev. With it, every
// PR that says READY enters the queue until --max (default 6) of them wait there.
//
// READY here is narrower than in land.mjs, because nobody is watching:
//   - no draft, no fork, no hold label or hold date (review-worker.mjs)
//   - land.mjs says READY and its review gate passes for the head
//   - risk low or standard, by the label and by the paths, and no agent-rules
//     path: the opposing review of the others is checked by hand
//   - a clean code-reviewer and a clean security-reviewer record for the head
//   - a changed web app that the UI smoke covers has passed it on the head
//
// Pause it on this machine: write the reason into
// ~/.config/grenmet-factory/land-hold. Delete the file to go on.
//
// No model calls. Exit: 0 done (also when nothing was ready), 1 a PR could not
// be read or queued, 2 usage or no list from GitHub, 3 paused.

import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { clean, DEFAULT_REPO, defaultGh, run as land } from "./land.mjs";
import { loadDevPlan, uiCheck } from "./land-flow.mjs";
import { cleanReviewers, loadPull, makeApi } from "./review-gate.mjs";
import { reviewHold } from "./review-worker.mjs";

const MAX_QUEUED = 6;
const LIST_LIMIT = 100;
const REASON_LIMIT = 300;
const TITLE_LIMIT = 60;
const NUMBER = /^[1-9]\d*$/u;
const REVIEWERS = ["code-reviewer", "security-reviewer"];
const HOLD_FILE = join(homedir(), ".config/grenmet-factory/land-hold");
const LIST_FIELDS =
  "number,title,isDraft,isCrossRepository,labels,body,headRefOid";

export function parseArgs(argv) {
  const options = { apply: false, max: MAX_QUEUED };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--apply") options.apply = true;
    else if (arg === "--max" && NUMBER.test(argv[index + 1] ?? ""))
      options.max = Number(argv[++index]);
    else throw new Error(`unexpected argument '${clean(arg)}'`);
  }
  return options;
}

/** The pause text, "" for an empty file, or null when landing goes on. */
function readHold(path = HOLD_FILE) {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    // A pause that cannot be read is still a pause.
    return `the pause file cannot be read (${error.code})`;
  }
}

/** Open PRs into dev, oldest first. */
function listPulls(gh) {
  const args = ["pr", "list", "--repo", DEFAULT_REPO, "--base", "dev"];
  const listed = gh([
    ...args,
    "--state",
    "open",
    "--limit",
    String(LIST_LIMIT),
    "--json",
    LIST_FIELDS,
  ]);
  if (listed.status !== 0)
    throw new Error(`gh pr list failed: ${clean(listed.stderr)}`);
  return JSON.parse(listed.stdout).sort((a, b) => a.number - b.number);
}

/** Why the list alone already rules a PR out, or "". */
function setAside(pr, now) {
  if (pr.isDraft) return "draft";
  if (pr.isCrossRepository) return "from a fork";
  return reviewHold(pr, now)?.reason ?? "";
}

/** Why a PR that land.mjs calls READY still needs a person, or "". */
export function needsLead(report, reviewers) {
  if (report.risk.label === "high" || report.risk.computed === "high")
    return "risk:high, the lead checks the opposing review and lands it";
  if (!report.paths.known || report.paths.safety.length > 0)
    return "agent-rules or unknown paths, the lead lands it";
  const missing = REVIEWERS.filter((role) => !reviewers.includes(role));
  return missing.length > 0
    ? `no clean record for this head from ${missing.join(" and ")}`
    : "";
}

/** Runs land.mjs on the listed head and returns what it printed. */
function askLand(pr, flags, deps) {
  const lines = [];
  deps.land([String(pr.number), "--head", pr.headRefOid, ...flags], {
    gh: deps.gh,
    log: (text) => lines.push(text),
  });
  return lines.join("\n");
}

/** Reads one PR: { state: "queued" | "ready" | "waits", why }. */
function look(pr, deps) {
  const aside = setAside(pr, deps.now());
  if (aside) return { state: "waits", why: aside };
  const asked = JSON.parse(askLand(pr, ["--gate", "--json"], deps));
  // Merged or queued already: land.mjs then prints that line alone.
  if (asked.merge) {
    const queued = asked.merge.startsWith("QUEUED:");
    return { state: queued ? "queued" : "waits", why: asked.merge };
  }
  if (asked.verdictKind !== "READY")
    return { state: "waits", why: asked.verdict };
  if (!asked.gate.pass)
    return { state: "waits", why: `gate: ${asked.gate.failures.join("; ")}` };
  const { comments, reviewers } = deps.reviews(pr.number, pr.headRefOid);
  const lead = needsLead(asked, reviewers);
  if (lead) return { state: "waits", why: lead };
  const ui = deps.ui(pr.number, pr.headRefOid, comments);
  if (ui.status === "block") return { state: "waits", why: `UI: ${ui.reason}` };
  return { state: "ready", why: "ready to enter the queue" };
}

/** Lets land.mjs check the PR once more and issue its pinned merge command. */
function enqueue(pr, deps) {
  const last = askLand(pr, ["--merge", "--no-wait"], deps).split("\n").at(-1);
  const entered = last.startsWith("QUEUED:") || last.startsWith("MERGED ");
  return { state: entered ? "queued" : "failed", why: last };
}

// One unreadable PR must not keep the others waiting.
function guarded(step) {
  try {
    return step();
  } catch (error) {
    return { state: "failed", why: error.message };
  }
}

function defaultReviews(number, head) {
  const data = loadPull(number, makeApi());
  // A push between the two reads: the records of the new head say nothing here.
  const same = data.head.toLowerCase() === head.toLowerCase();
  return {
    comments: data.issueComments,
    reviewers: same ? cleanReviewers(data) : [],
  };
}

function defaultUi(gh) {
  let plan;
  return (number, head, comments) => {
    plan ??= loadDevPlan(process.cwd());
    return uiCheck(gh, DEFAULT_REPO, number, head, comments, plan);
  };
}

export function run(argv, overrides = {}) {
  const gh = overrides.gh ?? defaultGh;
  const deps = {
    hold: readHold,
    land,
    log: console.log,
    now: Date.now,
    reviews: defaultReviews,
    ui: defaultUi(gh),
    ...overrides,
    gh,
  };
  const options = parseArgs(argv);
  const hold = deps.hold();
  if (hold !== null) {
    deps.log(`PAUSED: ${clean(hold) || "no reason given"}`);
    return 3;
  }
  const found = listPulls(gh).map((pr) => ({
    pr,
    ...guarded(() => look(pr, deps)),
  }));
  let queued = found.filter((entry) => entry.state === "queued").length;
  for (const entry of found) {
    if (options.apply && entry.state === "ready") {
      if (queued < options.max)
        Object.assign(
          entry,
          guarded(() => enqueue(entry.pr, deps))
        );
      else entry.why = "ready, the queue is full";
      if (entry.state === "queued") queued += 1;
    }
    deps.log(
      `#${entry.pr.number} ${entry.state}: ${clean(entry.why, REASON_LIMIT)} (${clean(entry.pr.title, TITLE_LIMIT)})`
    );
  }
  return found.some((entry) => entry.state === "failed") ? 1 : 0;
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
    console.error(`land-ready: ${clean(error.message)}`);
    console.error(
      "Usage: node scripts/agents/land-ready.mjs [--apply] [--max N]"
    );
    process.exitCode = 2;
  }
}
