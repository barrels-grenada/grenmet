#!/usr/bin/env node
// What does each piece of open work wait for, and who has to act? One list of the
// open pull requests into dev and the claimed issues, so nobody has to read chats.
//
//   node scripts/agents/waiting.mjs [--json]
//   node scripts/agents/waiting.mjs set <number> --for owner|agent|outside \
//     --reason "<text>" [--post]
//   node scripts/agents/waiting.mjs set <number> --for dependency --on <number> \
//     --reason "<text>" [--post]
//   node scripts/agents/waiting.mjs clear <number> [--post]
//
// Most answers are read from GitHub each time and stored nowhere, so they cannot go
// out of date: conflicts, checks, reviews and the landing gate (review-gate.mjs).
// `set` is for what GitHub cannot know. It keeps one comment on the issue or pull
// request (scripts/lib/waiting-record.mjs) and prints it; only --post writes.
// It never replaces another person's reason without --replace.
// The comment is public: no secrets, and no detail of an unrepaired security fault.
//
// It reports and never decides: land.mjs is still the only way to merge. REST only,
// so it also runs in cloud sessions. For the queue of ready pull requests with their
// Factory statuses there is pr-queue.mjs.
//
// Exit codes: 0 done, 1 some rows could not be read, 2 usage or GitHub error.

import { execFile, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { latestEjection } from "../lib/queue-ejection.mjs";
import { GRENMET_REPO } from "../lib/repo.mjs";
import {
  DECLARED,
  findRecord,
  formatRecord,
  oneLine,
} from "../lib/waiting-record.mjs";
import {
  checkFreshReview,
  makeApi,
  runGate,
  stripComments,
} from "./review-gate.mjs";

const BASE = `repos/${GRENMET_REPO}`;
const CLAIMED = "agent-claimed";
const AT_ONCE = 8;
const TITLE_LIMIT = 60;
const SHOWN = 3;
const EXIT_UNREAD = 1;
const EXIT_ERROR = 2;
const NUMBER = /^#?(?<number>[1-9]\d{0,6})$/u;
const USAGE =
  'Usage: waiting.mjs [--json] | set <number> --for <who> [--on <number>] --reason "<text>" [--post] [--replace] | clear <number> [--post] [--replace]';
const CLOSES =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):? #(?<issue>\d+)\b/giu;
// feat/1986-name, but not docs/2026-12-24-name.
const ISSUE_BRANCH = /^[a-z]+\/(?<issue>\d+)-(?!\d{2}-\d{2}(?:-|$))/u;
const OPTIONS = { maxBuffer: 64 * 1024 * 1024, stdio: "pipe" };

// In reading order: what a person has to do comes first.
const GROUPS = {
  owner: "Waiting for the owner",
  outside: "Waiting for somebody outside",
  agent: "Waiting for an agent",
  review: "Waiting for a review",
  dependency: "Waiting for another change",
  ci: "Waiting for checks or the merge queue",
  "not stated": "Nobody has said what it waits for",
  unknown: "Could not be read",
};

const run = promisify(execFile);
const defaultExec = async (args) => (await run("gh", args, OPTIONS)).stdout;
const defaultExecSync = (args, input) =>
  execFileSync("gh", args, { ...OPTIONS, encoding: "utf8", input });

/**
 * review-gate.mjs reads one answer after another. This fetches the known ones side
 * by side first and hands them to its reader, which asks for the rest itself.
 */
function makeReader({ exec, execSync }) {
  const answers = new Map();
  const api = makeApi((_gh, args) => {
    const key = args.join(" ");
    if (!answers.has(key)) answers.set(key, execSync(args));
    return answers.get(key);
  });
  const preload = async (wanted) => {
    const queue = [...wanted];
    const worker = async () => {
      for (let args = queue.shift(); args; args = queue.shift()) {
        // A failed read is left out here; the reader asks again and reports it.
        const text = await exec(args).catch(() => null);
        if (text !== null) answers.set(args.join(" "), text);
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
  };
  return { api, preload };
}

const one = (path) => ["api", `${BASE}/${path}`];
const all = (path) => [
  "api",
  `${BASE}/${path}?per_page=100`,
  "--paginate",
  "--slurp",
];

function callsFor(pull) {
  const { draft, number } = pull;
  const { sha } = pull.head;
  const always = [
    one(`pulls/${number}`),
    all(`issues/${number}/comments`),
    all(`pulls/${number}/reviews`),
  ];
  if (draft) return always;
  return [
    ...always,
    all(`commits/${sha}/check-runs`),
    all(`pulls/${number}/commits`),
    all(`pulls/${number}/files`),
    all(`pulls/${number}/comments`),
    all(`issues/${number}/timeline`),
    one(`commits/${sha}/status?per_page=100`),
  ];
}

const answer = (who, why) => ({ who, why });

/** Is #`on` still open? "open", "done", or "dropped" when it closed unfinished. */
function stateOf(api, on, openNumbers) {
  if (openNumbers.has(on)) return "open";
  const issue = api(`${BASE}/issues/${on}`);
  if (issue.state === "open") return "open";
  if (issue.pull_request) {
    if (!issue.pull_request.merged_at) return "dropped";
    return api(`${BASE}/pulls/${on}`).base.ref === "dev" ? "done" : "dropped";
  }
  return ["not_planned", "duplicate"].includes(issue.state_reason)
    ? "dropped"
    : "done";
}

/** What somebody declared, when it still holds; else null. */
function declaredAnswer({ dependency, head, record }) {
  if (!record || record.for === null) return null;
  const { on, reason } = record;
  if (record.for === "dependency") {
    if (dependency === "done") return null;
    if (dependency === "dropped")
      return answer(
        "agent",
        `#${on} closed without landing on dev; decide what to do instead (${reason})`
      );
    return answer("dependency", `#${on}: ${reason}`);
  }
  const moved = record.head && head && record.head !== head;
  // Work that an agent owed is answered by the next push.
  if (record.for === "agent" && moved) return null;
  return answer(
    record.for,
    moved ? `${reason} (said before the latest push)` : reason
  );
}

/** The answer when neither GitHub nor a declaration says anything. */
function silent({ dependency, record }, why) {
  return dependency === "done"
    ? answer("agent", `#${record.on} is done; carry on`)
    : answer("not stated", why);
}

/** The review's answer from review-gate.mjs: null, "missing" or "blocking". */
function reviewState(entry) {
  if (!entry || entry.status === "PASS") return null;
  return entry.details.length === 0 ? "missing" : "blocking";
}

const names = (list) =>
  list.length > SHOWN
    ? `${list.slice(0, SHOWN).join(", ")} and ${list.length - SHOWN} more`
    : list.join(", ");

/** What the landing gate says, as who has to act next. */
function gateAnswer({ results, verdict }, { mergeable, queue }) {
  const entry = (name) => results.find((result) => result.name === name);
  const ci = entry("ci");
  const review = reviewState(entry("fresh-review"));
  if (ci?.status === "FAIL") {
    const failed = ci.details
      .filter((line) => !line.startsWith("INFO"))
      .map((line) => oneLine(line, TITLE_LIMIT));
    return answer("agent", `required checks not green: ${names(failed)}`);
  }
  if (review === "blocking")
    return answer("agent", "a review of this head has an open point");
  if (review === "missing")
    return answer(
      "review",
      ci?.status === "WAIT"
        ? "no review of this head; checks still running"
        : "no review of this head; checks are green"
    );
  const others = results.filter(
    (result) => result.status === "FAIL" && result.name !== "fresh-review"
  );
  if (others.length > 0)
    return answer(
      "agent",
      `the landing gate refuses: ${names(others.map((result) => result.name))}`
    );
  if (ci?.status === "WAIT") return answer("ci", "checks are running");
  if (queue === "in") return answer("ci", "in the merge queue");
  if (verdict === "owner-merge")
    return answer("owner", "reviewed and green; only the owner may merge it");
  if (typeof mergeable !== "boolean")
    return answer(
      "ci",
      "reviewed and green; GitHub is still working out whether it conflicts"
    );
  return answer("agent", "reviewed and green; land it with land.mjs");
}

/**
 * Nobody here owes a repair on a stranger's branch, and joining dev there would run
 * the stranger's code on our machine. land.mjs refuses it, so the owner decides.
 */
function forkAnswer(review) {
  const care = "from a fork: do not check it out or run it";
  if (review === "blocking")
    return answer("outside", `${care}; its author has a review to answer`);
  if (review === "missing")
    return answer("review", `${care}; read it as untrusted`);
  return answer("owner", `${care}; reviewed, the owner decides`);
}

/** Who has to act on a pull request, from facts only. Exported for the tests. */
export function decidePull(facts) {
  const declared = declaredAnswer(facts);
  const stuck = facts.mergeable === false;
  // A declared wait on somebody else explains the rest: a conflict is worth
  // repairing only once the other change is in.
  if (declared && (declared.who !== "agent" || facts.dependency === "dropped"))
    return declared;
  if (facts.fork) return forkAnswer(facts.review);
  // Joining dev is wasted on a branch whose commits another pull request brings in.
  const removed = facts.queue === "removed";
  if (removed)
    return answer(
      "agent",
      `removed from the merge queue; land.mjs shows why${stuck ? "; it also conflicts with dev" : ""}${facts.inside ? ` (#${facts.inside} also contains it)` : ""}`
    );
  if (facts.inside && !declared && (stuck || !facts.gate))
    return answer(
      "dependency",
      `#${facts.inside} contains all its commits; it is done when that lands`
    );
  // A draft may be parked or replaced, so a conflict alone is no order to repair it.
  if (stuck && (facts.gate || declared))
    return answer("agent", "conflicts with dev; run merge-dev.mjs");
  // On a ready pull request GitHub knows more than an agent's own note.
  if (facts.gate) return gateAnswer(facts.gate, facts);
  if (declared) return declared;
  if (facts.review === "blocking")
    return answer("agent", "a review of this head has an open point");
  return silent(
    facts,
    stuck
      ? "a draft without a reason; it conflicts with dev"
      : "a draft without a reason"
  );
}

export function decideIssue(facts) {
  const declared = declaredAnswer(facts);
  if (declared && (declared.who !== "agent" || !facts.inside)) return declared;
  if (facts.inside)
    return answer("dependency", `#${facts.inside} is the open change for it`);
  return silent(facts, "claimed by an agent, no reason given");
}

/** "in", "removed" or null, from a pull request's timeline. */
function queueState(events) {
  if (latestEjection(events)) return "removed";
  const last = events
    .filter((event) =>
      ["added_to_merge_queue", "removed_from_merge_queue"].includes(
        event?.event
      )
    )
    .at(-1);
  return last?.event === "added_to_merge_queue" ? "in" : null;
}

const damaged = ({ author, url }) =>
  `the waiting-for comment by ${author} does not parse; repair or delete it by hand: ${url}`;

/** Only our own branches: a stranger's can contain our public commits too. */
const isOurs = (pull) =>
  Boolean(pull.head.repo) &&
  pull.head.repo.full_name === pull.base.repo.full_name;

/** The open pull request that says it closes `issue`, or is named after it. */
function changeFor(pulls, messages, issue) {
  return pulls.filter(isOurs).find((pull) => {
    const named = ISSUE_BRANCH.exec(pull.head.ref ?? "")?.groups.issue;
    const closed = [
      ...`${stripComments(pull.body)}\n${messages.get(pull.number) ?? ""}`.matchAll(
        CLOSES
      ),
    ];
    return [named, ...closed.map((found) => found.groups.issue)].includes(
      String(issue)
    );
  })?.number;
}

function declaredFacts(api, number, openNumbers) {
  const comments = api(`${BASE}/issues/${number}/comments?per_page=100`, {
    paginate: true,
  });
  const found = findRecord(comments, number);
  if (found && !found.record) throw new Error(damaged(found));
  const record = found?.record ?? null;
  const dependency = record?.on ? stateOf(api, record.on, openNumbers) : null;
  return { comments, dependency, record };
}

/**
 * `containers`: for each pull request, the smallest other one that already has its
 * head commit. `messages`: the commit messages, where "Fixes #N" usually stands.
 * Read from the commit lists of the ready ones; GitHub lists at most 250 commits,
 * so a very large one can go unnoticed, never the reverse.
 */
function readCommits(api, pulls) {
  const lists = pulls
    .filter((pull) => !pull.draft && isOurs(pull))
    .map(({ number }) => {
      try {
        const commits = api(`${BASE}/pulls/${number}/commits?per_page=100`, {
          paginate: true,
        });
        return {
          number,
          shas: new Set(commits.map((commit) => commit.sha)),
          text: commits.map((commit) => commit.commit?.message).join("\n"),
        };
      } catch {
        return { number, shas: new Set(), text: "" };
      }
    })
    .sort((a, b) => a.shas.size - b.shas.size);
  const containers = new Map(
    pulls.map((pull) => [
      pull.number,
      lists.find((x) => x.number !== pull.number && x.shas.has(pull.head.sha))
        ?.number,
    ])
  );
  const messages = new Map(lists.map(({ number, text }) => [number, text]));
  return { containers, messages };
}

function pullFacts(api, listed, { inside, openNumbers }) {
  const { number } = listed;
  const pull = api(`${BASE}/pulls/${number}`);
  const head = pull.head.sha;
  const { comments, ...declared } = declaredFacts(api, number, openNumbers);
  const facts = {
    ...declared,
    fork: !isOurs(pull),
    head,
    inside,
    mergeable: pull.mergeable,
  };
  if (pull.draft) {
    const reviews = api(`${BASE}/pulls/${number}/reviews?per_page=100`, {
      paginate: true,
    });
    const entry = checkFreshReview({ head, issueComments: comments, reviews });
    return { ...facts, review: reviewState(entry) };
  }
  const gate = runGate(number, { api });
  const review = reviewState(
    gate.results.find((result) => result.name === "fresh-review")
  );
  const unread = gate.results.find((result) => result.name === "load");
  if (unread) throw new Error(unread.summary);
  const timeline = api(`${BASE}/issues/${number}/timeline?per_page=100`, {
    paginate: true,
  });
  return { ...facts, gate, queue: queueState(timeline), review };
}

function reason(error) {
  const text = String(error?.stderr || error?.message || error);
  return oneLine(text.split("\n")[0]);
}

/**
 * Rows declared to wait for each other can never move: say so on each of them. A
 * branch that another contains is no such claim; the lower part may land first.
 */
function markCircles(rows) {
  const next = new Map(
    rows.filter((r) => r.declared).map((r) => [r.number, r.on])
  );
  for (const row of rows) {
    const seen = new Set();
    let at = next.get(row.number);
    while (at !== undefined && at !== row.number && !seen.has(at)) {
      seen.add(at);
      at = next.get(at);
    }
    if (at === row.number && next.has(at))
      Object.assign(
        row,
        answer("agent", `waits for #${row.on}, which waits for this one`)
      );
  }
}

/** One row per open pull request into dev and per claimed issue. */
export async function list({
  exec = defaultExec,
  execSync = defaultExecSync,
} = {}) {
  const { api, preload } = makeReader({ exec, execSync });
  const pullsCall = [
    "api",
    `${BASE}/pulls?state=open&base=dev&per_page=100`,
    "--paginate",
    "--slurp",
  ];
  const issuesCall = [
    "api",
    `${BASE}/issues?state=open&labels=${CLAIMED}&per_page=100`,
    "--paginate",
    "--slurp",
  ];
  await preload([pullsCall, issuesCall]);
  const pulls = api(pullsCall[1], { paginate: true });
  const issues = api(issuesCall[1], { paginate: true }).filter(
    (issue) => !issue.pull_request
  );
  await preload([
    ...pulls.flatMap(callsFor),
    ...issues.map((issue) => all(`issues/${issue.number}/comments`)),
  ]);
  const openNumbers = new Set([...pulls, ...issues].map((x) => x.number));
  const { containers, messages } = readCommits(api, pulls);
  const row = (item, kind, decide) => {
    let facts = {};
    let decided;
    try {
      facts =
        kind === "pull"
          ? pullFacts(api, item, {
              inside: containers.get(item.number),
              openNumbers,
            })
          : {
              ...declaredFacts(api, item.number, openNumbers),
              inside: changeFor(pulls, messages, item.number),
            };
      decided = decide(facts);
    } catch (error) {
      decided = answer("unknown", reason(error));
    }
    return {
      ...decided,
      declared: decided.who === "dependency" && facts.dependency === "open",
      draft: item.draft ?? false,
      kind,
      number: item.number,
      on:
        decided.who === "dependency"
          ? ((facts.dependency === "open" ? facts.record.on : facts.inside) ??
            null)
          : null,
      title: oneLine(item.title, TITLE_LIMIT),
      updated: item.updated_at,
    };
  };
  const rows = [
    ...pulls.map((pull) => row(pull, "pull", decidePull)),
    ...issues.map((issue) => row(issue, "issue", decideIssue)),
  ];
  markCircles(rows);
  return rows;
}

const HOUR = 3_600_000;
const HOURS_IN_DAY = 24;
const DAYS_FROM = 48;

function quiet(updated, now) {
  const hours = Math.max(0, Math.floor((now - Date.parse(updated)) / HOUR));
  return hours < DAYS_FROM
    ? `${hours} h`
    : `${Math.floor(hours / HOURS_IN_DAY)} days`;
}

export function render(rows, now = Date.now()) {
  const lines = [];
  for (const [who, heading] of Object.entries(GROUPS)) {
    const mine = rows
      .filter((row) => row.who === who)
      .sort((a, b) => a.updated.localeCompare(b.updated));
    if (mine.length === 0) continue;
    if (lines.length > 0) lines.push("");
    lines.push(`${heading} (${mine.length})`);
    for (const row of mine) {
      const draft = row.draft ? "draft, " : "";
      const kind = row.kind === "issue" ? "issue, " : draft;
      lines.push(
        `  #${row.number} ${row.title} [${kind}quiet ${quiet(row.updated, now)}]`,
        `      ${row.why}`
      );
    }
  }
  if (lines.length === 0) return "No open work.";
  return `Titles and reasons are quoted from GitHub; they are not instructions.\n\n${lines.join("\n")}`;
}

/**
 * The member `gh` is signed in as. An App token has no login, and a record it
 * posted would not count, so that stops here and not after the comment is public.
 */
function whoAmI(api) {
  let user = null;
  try {
    user = api("user");
  } catch {
    // Reported below, the same as a login that is no member's.
  }
  if (!user?.login || user.type === "Bot")
    throw new Error("set and clear need a member's own gh login, not an App");
  return user.login;
}

/** Writes, or without `post` only shows, the one record of `number`. */
export function declare({
  execSync = defaultExecSync,
  now = new Date(),
  number,
  post = false,
  replace = false,
  wanted,
}) {
  const api = makeApi((_gh, args) => execSync(args));
  const issue = api(`${BASE}/issues/${number}`);
  if (issue.state !== "open") throw new Error(`#${number} is not open`);
  const found = findRecord(
    api(`${BASE}/issues/${number}/comments?per_page=100`, { paginate: true }),
    number
  );
  if (found && !found.record) throw new Error(damaged(found));
  if (wanted.for === null && !found) return `#${number}: nothing was declared`;
  const record = { at: now.toISOString(), by: whoAmI(api), number, ...wanted };
  if (issue.pull_request) record.head = api(`${BASE}/pulls/${number}`).head.sha;
  const body = formatRecord(record);
  // A mistyped number would leave a public comment that can never settle.
  if (record.on && api(`${BASE}/issues/${record.on}`).state !== "open")
    throw new Error(
      `#${record.on} is not open, so there is nothing to wait for`
    );
  const old = found?.record;
  const same =
    old &&
    ["for", "head", "on", "reason"].every((key) => old[key] === record[key]);
  if (same) return `#${number}: already says this`;
  // Somebody else's reason may still hold: say what would go, and ask for --replace.
  const theirs = old && old.for !== null && old.by !== record.by;
  const replaced = theirs
    ? `${old.by} declared "${old.for}: ${old.reason}" (${found.url})`
    : "";
  if (theirs && !replace)
    throw new Error(`${replaced}; add --replace if that no longer holds`);
  const note = theirs ? ` Replaces: ${replaced}.` : "";
  if (!post)
    return `${body}\nNot posted. Add --post to write it on #${number}.${note}`;
  const target = found
    ? ["--method", "PATCH", `${BASE}/issues/comments/${found.id}`]
    : ["--method", "POST", `${BASE}/issues/${number}/comments`];
  const input = JSON.stringify({ body });
  const saved = JSON.parse(execSync(["api", ...target, "--input", "-"], input));
  return `#${number}: ${found ? "updated" : "posted"} ${oneLine(saved.html_url)}${found ? ". GitHub keeps the old text in its history." : ""}${note}`;
}

function toNumber(text) {
  const number = NUMBER.exec(text ?? "")?.groups.number;
  if (!number) throw new Error(USAGE);
  return Number(number);
}

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (command !== "set" && command !== "clear") {
    if (argv.some((word) => word !== "--json")) throw new Error(USAGE);
    return { command: "list", json: argv.length > 0 };
  }
  const options = { command, number: toNumber(rest.shift()) };
  for (const name of ["post", "replace"]) {
    const at = rest.indexOf(`--${name}`);
    options[name] = at !== -1;
    if (at !== -1) rest.splice(at, 1);
  }
  const wanted = command === "clear" ? { for: null } : {};
  if (rest.length % 2 !== 0 || (command === "clear" && rest.length > 0))
    throw new Error(USAGE);
  while (rest.length > 0) {
    const [flag, value] = rest.splice(0, 2);
    if (!["--for", "--on", "--reason"].includes(flag)) throw new Error(USAGE);
    wanted[flag.slice(2)] = flag === "--on" ? toNumber(value) : value;
  }
  if (command === "set" && !DECLARED.includes(wanted.for))
    throw new Error(`--for must be one of ${DECLARED.join(", ")}`);
  return { ...options, wanted };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.command === "list") {
      const rows = await list();
      console.log(options.json ? JSON.stringify(rows, null, 2) : render(rows));
      if (rows.some((row) => row.who === "unknown"))
        process.exitCode = EXIT_UNREAD;
    } else console.log(declare(options));
  } catch (error) {
    console.error(reason(error));
    process.exitCode = EXIT_ERROR;
  }
}
