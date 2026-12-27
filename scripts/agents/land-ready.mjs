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
// ~/.config/grenmet-factory/land-ready.json, and pauses itself when it cannot
// read that file.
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
  onlyWritersApprove,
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
// More than ever stay open: an armed PR behind the limit would not be seen.
const LIST_LIMIT = 1000;
// GitHub shows an App as "app/name" or "name[bot]", by the way it is asked.
const FACTORY_APP = /^(?:app\/)?barrels-factory(?:\[bot\])?$/u;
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
const THREADS_QUERY =
  "query($owner:String!,$name:String!,$number:Int!,$endCursor:String){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100,after:$endCursor){totalCount pageInfo{hasNextPage endCursor} nodes{isResolved}}}}}";
const QUEUE_QUERY =
  'query($owner:String!,$name:String!){repository(owner:$owner,name:$name){mergeQueue(branch:"dev"){entries(first:100){totalCount nodes{pullRequest{number}}}}}}';
const LIST_FIELDS =
  "number,title,isDraft,isCrossRepository,labels,body,headRefOid,autoMergeRequest";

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

/** How many inline conversations of the PR are open; outdated ones count too. */
export function readThreads(gh, number) {
  const [owner, name] = DEFAULT_REPO.split("/");
  const fields = [`query=${THREADS_QUERY}`, `owner=${owner}`, `name=${name}`];
  const args = fields.flatMap((field) => ["-f", field]);
  const pages = ["--paginate", "--slurp", "-F", `number=${number}`];
  const asked = gh(["api", "graphql", ...pages, ...args]);
  const parts =
    asked.status === 0
      ? JSON.parse(asked.stdout).map(
          (page) => page?.data?.repository?.pullRequest?.reviewThreads
        )
      : [];
  const threads = parts.flatMap((part) => part?.nodes ?? []);
  if (!parts[0] || parts[0].totalCount > threads.length)
    throw new Error("the inline conversations could not be read");
  return threads.filter((thread) => !thread.isResolved).length;
}

/** Asks once per person whether they may write to the repository. */
function writers(gh) {
  const known = new Map();
  return (login) => {
    if (!known.has(login)) {
      const path = `repos/${DEFAULT_REPO}/collaborators/${encodeURIComponent(login)}/permission`;
      const asked = gh(["api", path]);
      if (asked.status !== 0)
        throw new Error("a reviewer's access could not be read");
      const { permission } = JSON.parse(asked.stdout);
      known.set(login, permission === "admin" || permission === "write");
    }
    return known.get(login);
  };
}

/** The numbers of the PRs that wait in dev's merge queue now. */
function readQueue(gh) {
  const [owner, name] = DEFAULT_REPO.split("/");
  const fields = [`query=${QUEUE_QUERY}`, `owner=${owner}`, `name=${name}`];
  const asked = gh(["api", "graphql", ...fields.flatMap((f) => ["-f", f])]);
  const entries =
    asked.status === 0
      ? JSON.parse(asked.stdout)?.data?.repository?.mergeQueue?.entries
      : null;
  // Without the whole queue nobody knows what may still enter it.
  if (!entries || entries.totalCount > entries.nodes.length)
    throw new Error("the merge queue could not be read");
  return new Set(entries.nodes.map((node) => node.pullRequest.number));
}

/** Why the list alone already rules a PR out, or "". */
function setAside(pr, now) {
  if (pr.isDraft) return "draft";
  if (pr.isCrossRepository) return "from a fork";
  if (pr.labels.some((label) => label.name === "risk:high"))
    return "risk:high, the lead checks the opposing review and lands it";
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
function askLand(pr, flags, deps, lastWord) {
  const lines = [];
  deps.land([String(pr.number), "--head", pr.headRefOid, ...flags], {
    gh: deps.gh,
    lastWord,
    log: (text) => lines.push(text),
  });
  return lines.join("\n");
}

/** Why the reviews, remarks and files of this head need a person, or "". */
function readerProblem(pr, asked, loaded, deps) {
  const data = onlyWritersApprove(loaded, deps.mayWrite);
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

/** True when its App armed the PR; without a name, when this tool queued it. */
function isMine(pr, deps) {
  const armedBy = pr.autoMergeRequest?.enabledBy?.login;
  return armedBy
    ? FACTORY_APP.test(armedBy)
    : deps.state.queued[pr.number] !== undefined;
}

/** Lets land.mjs turn auto-merge off; it may not merge if that changed. */
function disarm(pr, deps) {
  const never = () => "only auto-merge was to be turned off";
  const lines = askLand(pr, ["--merge", "--no-wait"], deps, never);
  return lines.split("\n").at(-1);
}

/** Reads one PR: { state: "queued" | "ready" | "waits" | "failed", why }. */
function look(pr, queue, deps) {
  if (queue.has(pr.number))
    return { state: "queued", why: "in the merge queue" };
  const aside = setAside(pr, deps.now());
  // A PR that this tool queued before may still be armed, whatever holds it now.
  const mine = deps.apply && isMine(pr, deps);
  if (aside && !mine) return { state: "waits", why: aside };
  const asked = JSON.parse(askLand(pr, ["--gate", "--json"], deps));
  // Merged, queued or armed meanwhile: land.mjs then prints that line alone.
  if (asked.merge) {
    // Armed outside the queue, a later push would merge without a review.
    if (!asked.merge.startsWith("ARMED"))
      return { state: "waits", why: asked.merge };
    // An earlier run of this tool was cut off after its command: take it back,
    // also when a push has replaced that head since.
    return { state: "failed", why: mine ? disarm(pr, deps) : asked.merge };
  }
  if (aside) return { state: "waits", why: aside };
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

/** Why the queue as it is now has no room for this PR, or "". */
function queueProblem(entry, max, deps) {
  const queue = deps.queue(deps.gh);
  if (queue.size >= max) return "ready, the queue is full";
  if (!entry.generated) return "";
  for (const number of queue)
    if (hasGenerated(deps.load(number)))
      return `ready, after #${number}: only one PR with migrations or generated files at a time`;
  return "";
}

/** What changed since the PR was read: a run can take many minutes. */
function lastLook(entry, max, deps) {
  if (deps.hold() !== null) return "paused during this run";
  const pr = listPulls(deps.gh).find((item) => item.number === entry.pr.number);
  if (!pr) return "no longer open";
  return (
    setAside(pr, deps.now()) ||
    readerProblem(entry.pr, entry.asked, deps.load(pr.number), deps) ||
    queueProblem(entry, max, deps)
  );
}

/** Lets land.mjs check the PR once more and issue its pinned merge command. */
function enqueue(entry, max, deps) {
  const { headRefOid: head, number } = entry.pr;
  const before = deps.state.queued[number];
  const heads = before?.heads ?? {};
  const times = heads[head] ?? 0;
  if (times >= MAX_ENTRIES)
    return {
      state: "waits",
      why: `this head was queued ${times} times already; a person looks first`,
    };
  const early = queueProblem(entry, max, deps);
  if (early) return { state: "waits", why: early };

  let stopped = "";
  // land.mjs asks this directly before the merge command.
  const lastWord = () => {
    try {
      stopped = lastLook(entry, max, deps);
    } catch (error) {
      stopped = error.message;
    }
    if (stopped) return stopped;
    // Written down first: a run that is cut off now must still count.
    deps.state.queued[number] = {
      heads: { ...heads, [head]: times + 1 },
      told: false,
    };
    deps.save(deps.state);
    return "";
  };
  const flags = ["--merge", "--no-wait"];
  const lines = askLand(entry.pr, flags, deps, lastWord).split("\n");
  if (stopped) return { state: "waits", why: stopped };
  const entered = lines.findLast(
    (line) => line.startsWith("QUEUED:") || line.startsWith("MERGED ")
  );
  if (entered) return { state: "queued", why: entered };
  if (!lines.at(-1).startsWith("REFUSED:"))
    return { state: "failed", why: lines.at(-1) };
  // Refused before the command: this was not one of the two entries.
  if (before) deps.state.queued[number] = before;
  else delete deps.state.queued[number];
  deps.save(deps.state);
  return { state: "waits", why: lines.at(-1) };
}

/** A pause queues nothing, but auto-merge that this tool left armed goes off. */
function takeBack(deps) {
  const mine = listPulls(deps.gh).filter((pr) => isMine(pr, deps));
  if (mine.length === 0) return;
  const queue = deps.queue(deps.gh);
  for (const pr of mine) {
    const { state, why } = guarded(() => look(pr, queue, deps));
    if (state === "failed") deps.log(`#${pr.number} ${state}: ${clean(why)}`);
  }
}

// One unreadable PR must not keep the others waiting.
function guarded(step) {
  try {
    return step();
  } catch (error) {
    return { state: "failed", why: error.message };
  }
}

/** One line for each PR this tool queued that has left the queue since. */
function outcomes(state, found, queue, gh) {
  const lines = [];
  for (const [key, kept] of Object.entries(state.queued)) {
    const number = Number(key);
    if (queue.has(number)) continue;
    const entry = found.find((item) => item.pr.number === number);
    // Told once for each time it entered. "ready": it may enter once more.
    if (entry && (entry.state === "ready" || kept.told)) continue;
    const asked = gh(["api", `repos/${DEFAULT_REPO}/pulls/${number}`]);
    if (asked.status !== 0) continue;
    const pull = JSON.parse(asked.stdout);
    if (pull.state === "open") {
      if (!entry) continue;
      lines.push(`#${number} is not in the queue any more: ${entry.why}`);
      kept.told = true;
      continue;
    }
    lines.push(
      pull.merged_at
        ? `#${number} merged into dev at ${pull.merged_at}`
        : `#${number} was closed without merging`
    );
    delete state.queued[key];
  }
  return lines.map((line) => clean(line, REASON_LIMIT));
}

/** Tells the owner's phone, and saves only what was really told. */
function tell(lines, save, deps) {
  if (lines.length > 0) {
    const body = lines.map((line) => `- ${line}`).join("\n");
    const path = `repos/${DEFAULT_REPO}/issues/${LANDED_ISSUE}/comments`;
    const sent = deps.gh(["api", path, "-f", `body=${body}`]);
    if (sent.status !== 0) {
      deps.log(`the alert was not sent: ${clean(sent.stderr)}`);
      return false;
    }
  }
  save();
  return true;
}

function readState(path = STATE_FILE) {
  try {
    return { ...EMPTY_STATE, ...JSON.parse(readFileSync(path, "utf8")) };
  } catch (error) {
    if (error.code === "ENOENT") return structuredClone(EMPTY_STATE);
    // Without its memory the tool could queue a broken head again and again.
    return {
      ...structuredClone(EMPTY_STATE),
      broken: `${path}: ${error.message}`,
    };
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

function readJobs(gh, id) {
  const path = `repos/${DEFAULT_REPO}/actions/runs/${id}/jobs?per_page=100`;
  const listed = gh(["api", path]);
  return listed.status === 0 ? JSON.parse(listed.stdout).jobs : null;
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
  if (deps.state.broken)
    return `its memory cannot be read, a person looks, then deletes it and the pause file (${deps.state.broken})`;
  const jobsOf = (id) => deps.jobs(deps.gh, id);
  return (
    deps.stale(deps.tools) ||
    smokeProblem(deps.smoke(deps.gh), deps.now(), jobsOf)
  );
}

/** Sends what the owner has to know from this run; false when that failed. */
function report(stopped, found, deps) {
  // A broken memory cannot hold "already told": the pause file does that.
  if (deps.state.broken) {
    const line = clean(`landing stopped: ${stopped}`, REASON_LIMIT);
    return tell([line], () => deps.pause(line), deps);
  }
  const next = structuredClone(deps.state);
  const lines = outcomes(next, found, deps.queue(deps.gh), deps.gh);
  if (stopped && stopped !== next.stopped)
    lines.push(clean(`landing stopped: ${stopped}`, REASON_LIMIT));
  next.stopped = stopped;
  return tell(lines, () => deps.save(next), deps);
}

export function run(argv, overrides = {}) {
  const gh = overrides.gh ?? defaultGh;
  const deps = {
    hold: readHold,
    jobs: readJobs,
    land,
    load: (number) => ({
      ...loadPull(number, makeApi()),
      openThreads: readThreads(gh, number),
    }),
    log: console.log,
    mayWrite: writers(gh),
    now: Date.now,
    pause: (reason) => writeFileSync(HOLD_FILE, `${reason}\n`),
    queue: readQueue,
    save: saveState,
    smoke: readSmoke,
    stale: staleProblem,
    tools: toolFiles(),
    ui: defaultUi(gh),
    ...overrides,
    gh,
  };
  const options = parseArgs(argv);
  deps.apply = options.apply;
  deps.state = (overrides.readState ?? readState)();
  const hold = deps.hold();
  if (hold !== null) {
    deps.log(`PAUSED: ${clean(hold) || "no reason given"}`);
    if (options.apply) takeBack(deps);
    return 3;
  }
  const stopped = stopReason(deps);
  const queue = deps.queue(gh);
  const found = listPulls(gh).map((pr) => ({
    pr,
    ...guarded(() => look(pr, queue, deps)),
  }));
  if (options.apply && !stopped)
    for (const entry of found.filter((item) => item.state === "ready"))
      Object.assign(
        entry,
        guarded(() => enqueue(entry, options.max, deps))
      );
  for (const { pr, state, why } of found)
    deps.log(
      `#${pr.number} ${state}: ${clean(why, REASON_LIMIT)} (${clean(pr.title, TITLE_LIMIT)})`
    );
  if (stopped) deps.log(`STOPPED: ${clean(stopped, REASON_LIMIT)}`);
  const told = !options.apply || report(stopped, found, deps);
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
