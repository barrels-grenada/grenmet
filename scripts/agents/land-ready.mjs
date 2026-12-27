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
//   - no remark that still needs an answer, and no change to the landing tools
//     (land-ready-checks.mjs)
//   - a changed web app that the UI smoke covers has passed it on the head
//   - migrations and generated files: one such PR in the queue at a time
// The pause, the hold and the remarks are read again just before each merge
// command. One head enters the queue at most twice from here.
//
// It queues nothing while Staging Smoke has been red for two hours, or when
// this checkout has other landing tools than dev.
//
// Pause it on this machine: write the reason into
// ~/.config/grenmet-factory/land-hold. Delete the file to go on.
//
// With --apply it writes to the `factory-landed` issue (#2663) what merged,
// what the queue threw out, and why it stopped. It remembers what it queued in
// ~/.config/grenmet-factory/land-ready.json.
//
// No model calls. Exit: 0 done (also when nothing was ready), 1 a PR could not
// be read or queued, 2 usage or no list from GitHub, 3 paused.

import {
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { clean, DEFAULT_REPO, defaultGh, run as land } from "./land.mjs";
import { loadDevPlan, uiCheck } from "./land-flow.mjs";
import {
  openRemark,
  ownToolProblem,
  PLAN_FILE,
  smokeProblem,
  staleProblem,
  toolFiles,
} from "./land-ready-checks.mjs";
import { isGeneratedPath } from "./merge-result.mjs";
import {
  cleanReviewers,
  filePaths,
  loadPull,
  makeApi,
} from "./review-gate.mjs";
import { reviewHold } from "./review-worker.mjs";

const MAX_QUEUED = 6;
const LIST_LIMIT = 100;
const REASON_LIMIT = 300;
const TITLE_LIMIT = 60;
const NUMBER = /^[1-9]\d*$/u;
const REVIEWERS = ["code-reviewer", "security-reviewer"];
const MAX_ENTRIES = 2;
const LANDED_ISSUE = 2663;
const CONFIG = join(homedir(), ".config/grenmet-factory");
const HOLD_FILE = join(CONFIG, "land-hold");
const STATE_FILE = join(CONFIG, "land-ready.json");
const EMPTY_STATE = { queued: {}, stopped: "" };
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

/** Why the reviews, remarks and files of this head need a person, or "". */
function readerProblem(pr, asked, data, deps) {
  // A push between the two reads: the records of the new head say nothing here.
  if (data.head.toLowerCase() !== pr.headRefOid.toLowerCase())
    return "the head moved while it was read";
  return (
    needsLead(asked, cleanReviewers(data)) ||
    ownToolProblem(data, deps.tools) ||
    openRemark(data)
  );
}

const hasGenerated = (data) => filePaths(data.files).some(isGeneratedPath);

/** Reads one PR: { state: "queued" | "ready" | "waits" | "failed", why }. */
function look(pr, deps) {
  const aside = setAside(pr, deps.now());
  if (aside) return { state: "waits", why: aside };
  const asked = JSON.parse(askLand(pr, ["--gate", "--json"], deps));
  // Merged, queued or armed already: land.mjs then prints that line alone.
  if (asked.merge) {
    if (asked.merge.startsWith("QUEUED:"))
      return {
        generated: hasGenerated(deps.load(pr.number)),
        state: "queued",
        why: asked.merge,
      };
    // Armed outside the queue, a later push would merge without a review.
    const armed = asked.merge.startsWith("ARMED");
    return { state: armed ? "failed" : "waits", why: asked.merge };
  }
  if (asked.verdictKind !== "READY")
    return { state: "waits", why: asked.verdict };
  if (!asked.gate.pass)
    return { state: "waits", why: `gate: ${asked.gate.failures.join("; ")}` };
  const data = deps.load(pr.number);
  const problem = readerProblem(pr, asked, data, deps);
  if (problem) return { state: "waits", why: problem };
  const ui = deps.ui(pr.number, pr.headRefOid, data.issueComments);
  if (ui.status === "block") return { state: "waits", why: `UI: ${ui.reason}` };
  return {
    asked,
    generated: hasGenerated(data),
    state: "ready",
    why: "ready to enter the queue",
  };
}

/** What changed since the PR was read: a run can take many minutes. */
function lastLook(entry, deps) {
  if (deps.hold() !== null) return "paused during this run";
  const pr = listPulls(deps.gh).find((item) => item.number === entry.pr.number);
  if (!pr) return "no longer open";
  return (
    setAside(pr, deps.now()) ||
    readerProblem(entry.pr, entry.asked, deps.load(pr.number), deps)
  );
}

/** Lets land.mjs check the PR once more and issue its pinned merge command. */
function enqueue(entry, deps) {
  const problem = lastLook(entry, deps);
  if (problem) return { state: "waits", why: problem };
  const { headRefOid: head, number } = entry.pr;
  const before = deps.state.queued[number];
  const entries = before?.head === head ? before.entries : 0;
  if (entries >= MAX_ENTRIES)
    return {
      state: "waits",
      why: `this head was queued ${entries} times already; a person looks first`,
    };
  // Written down first: a run that is cut off here must still count.
  deps.state.queued[number] = { entries: entries + 1, head, told: false };
  deps.save(deps.state);
  const output = askLand(entry.pr, ["--merge", "--no-wait"], deps);
  const last = output.split("\n").at(-1);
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

/** Queues what is ready and changes `found` to what became of it. */
function enqueueReady(found, max, deps) {
  let queued = found.filter((entry) => entry.state === "queued").length;
  // Unknown files in the queue count as generated ones.
  let generated = found.some(
    (entry) => entry.state === "queued" && entry.generated !== false
  );
  for (const entry of found.filter((item) => item.state === "ready")) {
    if (queued >= max) entry.why = "ready, the queue is full";
    else if (entry.generated && generated)
      entry.why =
        "ready, after the PR with migrations or generated files that is in the queue";
    else {
      Object.assign(
        entry,
        guarded(() => enqueue(entry, deps))
      );
      if (entry.state === "queued") {
        queued += 1;
        generated ||= entry.generated;
      }
    }
  }
}

/** One line for each PR this tool queued that has left the queue since. */
function outcomes(state, found, gh) {
  const lines = [];
  for (const [number, kept] of Object.entries(state.queued)) {
    const entry = found.find((item) => String(item.pr.number) === number);
    if (entry) {
      // Told once for each time it entered; the count stays with the head.
      if (["queued", "ready"].includes(entry.state) || kept.told) continue;
      lines.push(`#${number} is not in the queue any more: ${entry.why}`);
      kept.told = true;
      continue;
    }
    const pull = gh(["api", `repos/${DEFAULT_REPO}/pulls/${number}`]);
    if (pull.status !== 0) continue;
    const { merged_at: merged, state: now } = JSON.parse(pull.stdout);
    if (now === "open") continue;
    lines.push(
      merged
        ? `#${number} merged into dev at ${merged}`
        : `#${number} was closed without merging`
    );
    delete state.queued[number];
  }
  return lines.map((line) => clean(line, REASON_LIMIT));
}

/** Tells the owner's phone, and saves only what was really told. */
function tell(lines, next, deps) {
  if (lines.length > 0) {
    const body = lines.map((line) => `- ${line}`).join("\n");
    const path = `repos/${DEFAULT_REPO}/issues/${LANDED_ISSUE}/comments`;
    const sent = deps.gh(["api", path, "-f", `body=${body}`]);
    if (sent.status !== 0) {
      deps.log(`the alert was not sent: ${clean(sent.stderr)}`);
      return false;
    }
  }
  deps.save(next);
  return true;
}

function readState(path = STATE_FILE) {
  try {
    return { ...EMPTY_STATE, ...JSON.parse(readFileSync(path, "utf8")) };
  } catch (error) {
    if (error.code === "ENOENT") return structuredClone(EMPTY_STATE);
    throw new Error(`${path} cannot be read (${error.message})`);
  }
}

function saveState(state, path = STATE_FILE) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.new`, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(`${path}.new`, path);
}

function readSmoke(gh) {
  const path = `repos/${DEFAULT_REPO}/actions/workflows/staging-smoke.yml/runs?per_page=30`;
  const listed = gh(["api", path]);
  return listed.status === 0 ? JSON.parse(listed.stdout).workflow_runs : null;
}

function defaultUi(gh) {
  // This checkout's own plan: staleProblem has compared it with dev's.
  const own = {
    git: () => ({
      status: 0,
      stdout: readFileSync(
        new URL(`../../${PLAN_FILE}`, import.meta.url),
        "utf8"
      ),
    }),
  };
  let plan;
  return (number, head, comments) => {
    plan ??= loadDevPlan(process.cwd(), own);
    return uiCheck(gh, DEFAULT_REPO, number, head, comments, plan);
  };
}

/** Why nothing at all may enter the queue now, or "". */
function stopReason(deps) {
  return (
    deps.stale(deps.tools) || smokeProblem(deps.smoke(deps.gh), deps.now())
  );
}

export function run(argv, overrides = {}) {
  const gh = overrides.gh ?? defaultGh;
  const deps = {
    hold: readHold,
    land,
    load: (number) => loadPull(number, makeApi()),
    log: console.log,
    now: Date.now,
    save: saveState,
    smoke: readSmoke,
    stale: staleProblem,
    tools: toolFiles(),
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
  deps.state = (overrides.readState ?? readState)();
  const stopped = stopReason(deps);
  const found = listPulls(gh).map((pr) => ({
    pr,
    ...guarded(() => look(pr, deps)),
  }));
  if (options.apply && !stopped) enqueueReady(found, options.max, deps);
  for (const { pr, state, why } of found)
    deps.log(
      `#${pr.number} ${state}: ${clean(why, REASON_LIMIT)} (${clean(pr.title, TITLE_LIMIT)})`
    );
  if (stopped) deps.log(`STOPPED: ${clean(stopped, REASON_LIMIT)}`);
  let told = true;
  if (options.apply) {
    const next = structuredClone(deps.state);
    const lines = outcomes(next, found, gh);
    if (stopped && !next.stopped)
      lines.push(clean(`landing stopped: ${stopped}`, REASON_LIMIT));
    next.stopped = stopped;
    told = tell(lines, next, deps);
  }
  if (stopped) return 3;
  return told && found.every((entry) => entry.state !== "failed") ? 0 : 1;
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
