#!/usr/bin/env node
// Daily dev -> staging promotion (see docs/operations/staging-promotion-automation.md).
// Staging only: the base is the constant below and the script refuses anything
// else. It never touches main, tags or production.
//
// Env: GH_TOKEN, GH_REPO, PROMOTE_STAGING_ENABLED, PROMOTE_STAGING_HOLD,
//      IGNORE_ENABLED_SWITCH, RESPECT_HOLD, DRY_RUN, GITHUB_STEP_SUMMARY,
//      PROMOTE_CI_WAIT_MINUTES (how long a slot waits for dev CI that is still
//      running; default 25, 0 turns waiting off).

import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { securityReviewsFor } from "../agents/review-lines.mjs";

export const BASE = "staging";
export const HEAD = "dev";
export const REQUIRED_WORKFLOWS = [
  "ci-api.yml",
  "ci-web.yml",
  "ci-api-client.yml",
];

const MERGE_SUBJECT = /^Merge pull request #(\d+) from /u;
const ALEMBIC_REVISION = /alembic\/versions\/[^/]+\.py$/u;
const PY_EXTENSION = /\.py$/u;
export function assertStagingOnly(base = BASE, head = HEAD) {
  if (base !== "staging" || head !== "dev") {
    throw new Error(
      `Refusing: this automation only promotes dev into staging (got ${head} -> ${base}).`
    );
  }
}

const PENDING_CI = /: (latest run still running|no run for this commit yet)$/u;
export const CI_POLL_MS = 60_000;
const DEFAULT_CI_WAIT_MINUTES = 25;

/**
 * True when every CI problem is a run that has not finished yet. A slot waits
 * for these (#2849); a failed or cancelled run is never waited for.
 */
export function onlyPending(problems) {
  return problems.length > 0 && problems.every((p) => PENDING_CI.test(p));
}

/** How long a slot waits for running dev CI, in milliseconds. */
export function ciWaitMs(env) {
  const raw = env.PROMOTE_CI_WAIT_MINUTES;
  const minutes =
    raw === undefined || raw === "" ? DEFAULT_CI_WAIT_MINUTES : Number(raw);
  if (!Number.isFinite(minutes) || minutes < 0) {
    return DEFAULT_CI_WAIT_MINUTES * 60_000;
  }
  return Math.min(minutes, 35) * 60_000;
}

// Staging Smoke is a workflow_run workflow: its runs report the default branch
// (main) as head branch, not staging; the pipeline is a push run on staging.
const STAGING_WORKFLOWS = [
  { workflow: "pipeline-staging.yml", args: ["--branch", BASE] },
  {
    workflow: "staging-smoke.yml",
    args: ["--branch", "main", "--event", "workflow_run"],
  },
];

/**
 * Names the staging workflow runs still queued or running. A cut waits for them
 * (the next hourly slot picks it up) so deploys never pile up or race.
 */
export function busyRuns(workflow, runs) {
  return runs
    .filter((run) => run.status !== "completed")
    .map((run) => `${workflow} run ${run.databaseId} is ${run.status}`);
}

function stagingBusy() {
  const busy = [];
  for (const { workflow, args } of STAGING_WORKFLOWS) {
    const runs = JSON.parse(
      gh([
        "run",
        "list",
        "--workflow",
        workflow,
        ...args,
        "--json",
        "databaseId,status",
        "--limit",
        "10",
      ])
    );
    busy.push(...busyRuns(workflow, runs));
  }
  return busy;
}

/** Decides whether to run. The switch and hold are always honoured. */
export function gate(env) {
  if (env.PROMOTE_STAGING_ENABLED !== "true") {
    return {
      run: false,
      reason: "PROMOTE_STAGING_ENABLED is not 'true'; automation is off.",
    };
  }
  if (env.PROMOTE_STAGING_HOLD === "true") {
    return { run: false, reason: "PROMOTE_STAGING_HOLD is 'true'; on hold." };
  }
  return { run: true, reason: "" };
}

/**
 * The latest run of a workflow for the commit must have completed with success.
 * Runs of the promotion PR itself are left out: its head is dev, so opening it
 * starts new runs on the same commit, and the re-check would wait for those.
 */
export function ciProblem(workflow, allRuns) {
  const runs = allRuns.filter((run) => run.event !== "pull_request");
  if (runs.length === 0) {
    return `${workflow}: no run for this commit yet`;
  }
  const latest = runs.reduce((a, b) => (b.databaseId > a.databaseId ? b : a));
  if (latest.status !== "completed") {
    return `${workflow}: latest run still running`;
  }
  return latest.conclusion === "success"
    ? ""
    : `${workflow}: latest run is ${latest.conclusion}`;
}

/** Numbers of included risk:high PRs that lack a Security review section. */
export function missingSecurityReview(pulls) {
  return pulls
    .map(describePull)
    .filter((pr) => pr.risk === "risk:high" && !pr.securitySection)
    .map((pr) => pr.number);
}

/** Titles are untrusted text: no mentions, no issue links, no markdown. */
export function safeTitle(title) {
  return `\`${String(title)
    .replaceAll("`", "'")
    .replaceAll(/[\r\n]+/gu, " ")}\``;
}

export function pullNumbers(subjects) {
  const numbers = [];
  for (const subject of subjects) {
    const match = MERGE_SUBJECT.exec(subject);
    if (match) {
      numbers.push(Number(match[1]));
    }
  }
  return numbers;
}

export function migrationsFromDiff(nameStatusLines) {
  const revisions = [];
  for (const line of nameStatusLines) {
    const [status, path] = line.split("\t");
    if (status === "A" && ALEMBIC_REVISION.test(path ?? "")) {
      revisions.push(path.split("/").pop().replace(PY_EXTENSION, ""));
    }
  }
  return revisions;
}

const labelNames = (pr) => (pr.labels ?? []).map((label) => label.name);

/** The Security review line naming this PR's head sha. */
export function hasSecurityReview(body, headSha) {
  return securityReviewsFor(body, headSha).length > 0;
}

const RISK_RANK = { "risk:low": 0, "risk:standard": 1, "risk:high": 2 };

/**
 * The tier a promotion trusts: the higher of the stored risk label(s) and the
 * tier recomputed from the PR's files (computedTier, "low"|"standard"|"high").
 * A missing or unknown label, several labels, or no recomputed tier are all
 * ambiguous and count as high, so removing a label can only raise the tier
 * the promotion checks, never lower it (#3408).
 */
export function effectiveRisk(labels, computedTier) {
  const stored = labels.filter((name) => name.startsWith("risk:"));
  const computed = `risk:${computedTier}`;
  if (
    stored.length === 0 ||
    !stored.every((name) => Object.hasOwn(RISK_RANK, name)) ||
    !Object.hasOwn(RISK_RANK, computed)
  ) {
    return "risk:high";
  }
  return [...stored, computed].reduce((a, b) =>
    RISK_RANK[b] > RISK_RANK[a] ? b : a
  );
}

export function describePull(pr) {
  const labels = labelNames(pr);
  const area = labels.find((name) => name.startsWith("area:")) ?? "other";
  const risk = effectiveRisk(labels, pr.computedTier);
  return {
    number: pr.number,
    title: pr.title,
    area,
    risk,
    securitySection: hasSecurityReview(pr.body, pr.headRefOid),
  };
}

const TIER_SCRIPT = "scripts/guardrails/risk-tier.mjs";
const TIER_LINE = /^risk-tier: (low|standard|high)$/mu;
const TIER_LIST = "apps/api/fastapi/module-tiers.json";

/**
 * The tier of a PR's file list by the rules at the dev tip being promoted, not
 * the rules on main (this workflow runs from main, so a path newly made high
 * on dev would otherwise still pass as standard, #3449). The two files are
 * read with `git show` into a scratch tree and run as a child process; any
 * failure is "high".
 */
export function devTipTier(pages, expected) {
  let dir;
  try {
    dir = mkdtempSync(join(tmpdir(), "promote-tier-"));
    for (const file of [TIER_SCRIPT, TIER_LIST]) {
      const text = git(["show", `origin/${HEAD}:${file}`]);
      if (!text) {
        return "high";
      }
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), `${text}\n`);
    }
    writeFileSync(join(dir, "files.json"), JSON.stringify(pages));
    const out = execFileSync(
      process.execPath,
      [
        join(dir, TIER_SCRIPT),
        "--pr-files",
        join(dir, "files.json"),
        "--expected",
        String(expected),
      ],
      {
        encoding: "utf8",
        // The dev-tip classifier is pure: it gets no token or other secret.
        env: { PATH: process.env.PATH },
        timeout: 60_000,
      }
    );
    const tier = TIER_LINE.exec(out)?.[1];
    return tier ?? "high";
  } catch {
    return "high";
  } finally {
    if (dir) {
      rmSync(dir, { force: true, recursive: true });
    }
  }
}

/**
 * Recomputes a merged PR's tier from its files with the same classifier as the
 * labeler and pr-open.mjs, taken from the dev tip. Any failure to read the
 * files is "high".
 */
export function recomputeTier(number, changedFiles) {
  try {
    const repo = process.env.GH_REPO || "{owner}/{repo}";
    const pages = JSON.parse(
      gh([
        "api",
        "--paginate",
        "--slurp",
        `repos/${repo}/pulls/${number}/files?per_page=100`,
      ])
    );
    const expected = Number.isInteger(changedFiles)
      ? changedFiles
      : Number.MAX_SAFE_INTEGER;
    return deps.tier(pages, expected);
  } catch {
    return "high";
  }
}

/**
 * Parses `git log --first-parent --format=%H%x09%P%x09%s` lines.
 */
export function parseFirstParent(logLines) {
  return logLines.map((line) => {
    const [sha = "", parents = "", ...rest] = line.split("\t");
    return {
      sha,
      parents: parents.split(" ").filter(Boolean).length,
      subject: rest.join("\t"),
    };
  });
}

/**
 * Returns the commits that are not a real merge of a PR: fewer than two
 * parents (a squash or rebase, whatever its subject says) or a subject that is
 * not `Merge pull request #N from`. Such a commit was never tier-checked
 * (#3449). The merge-queue form has the same subject and two parents.
 */
export function unrecognisedCommits(commits) {
  return commits.filter(
    (commit) => commit.parents < 2 || !MERGE_SUBJECT.test(commit.subject)
  );
}

/**
 * Checks each commit's PR number against GitHub: the PR must be MERGED and its
 * merge commit must be this very commit, so a crafted subject naming another
 * PR is refused. Returns the commits that fail.
 */
export function mismatchedMerges(commits, prs) {
  return commits.filter((commit) => {
    const number = pullNumbers([commit.subject])[0];
    const pr = prs.get(number);
    return pr?.state !== "MERGED" || pr.mergeCommit?.oid !== commit.sha;
  });
}

const describeCommit = (commit) =>
  `${commit.sha.slice(0, 9)} ${commit.subject}`;

export function buildBody({ date, sha, pulls, migrations, unlistedCommits }) {
  const missing = missingSecurityReview(pulls);
  const described = pulls.map(describePull);
  const groups = new Map();
  for (const pr of described) {
    groups.set(pr.area, [...(groups.get(pr.area) ?? []), pr]);
  }
  const lines = [
    `Automated promotion of \`dev\` into \`staging\` (${date}). Head: \`${sha.slice(0, 9)}\`.`,
    "",
    `## What this promotes (${described.length} PRs)`,
  ];
  for (const [area, prs] of [...groups].sort()) {
    lines.push("", `**${area}**`);
    for (const pr of prs) {
      lines.push(`- #${pr.number} ${safeTitle(pr.title)} (${pr.risk})`);
    }
  }
  if (unlistedCommits > 0) {
    lines.push(
      "",
      `Plus ${unlistedCommits} commit(s) that did not come from a merged PR.`
    );
  }
  lines.push("", "## Migrations");
  lines.push(
    migrations.length
      ? migrations.map((name) => `- \`${name}\``).join("\n")
      : "None added."
  );
  const high = described.filter((pr) => pr.risk === "risk:high");
  lines.push("", "## Risk");
  if (high.length === 0) {
    lines.push("No `risk:high` PR is included.");
  } else {
    for (const pr of high) {
      lines.push(
        `- #${pr.number} risk:high, security review section in its body: ${pr.securitySection ? "yes" : "NO (check before relying on this promotion)"}`
      );
    }
  }
  if (missing.length > 0) {
    lines.push(
      "",
      `**Auto-merge was NOT armed.** risk:high PR(s) ${missing.map((n) => `#${n}`).join(", ")} have no Security review section. The owner decides whether to merge this PR by hand.`
    );
  }
  lines.push(
    "",
    "## Gates",
    `- \`dev\` CI at \`${sha.slice(0, 9)}\` was green when this was created (${REQUIRED_WORKFLOWS.join(", ")}).`,
    "- Auto-merge is armed only when every included risk:high PR has a Security review section; GitHub then merges once the staging ruleset checks pass. Nothing is merged into `main` or released by this automation.",
    "",
    "## After merge",
    "- The Staging Pipeline deploys; the Staging smoke workflow tests it and comments here.",
    "- Review the smoke result, then do the signed-in checks with the staging test account.",
    "- Migrations above run on deploy.",
    '- A failed deploy opens or updates the issue "Staging deploy failed"; set `PROMOTE_STAGING_HOLD=true` until it is fixed.',
    "",
    "Generated by `.github/workflows/promote-staging.yml`."
  );
  return lines.join("\n");
}

// A hung call must fail the run (and disarm), not hold the job to its timeout.
const GH_TIMEOUT_MS = 120_000;

function defaultGh(args, options = {}) {
  return execFileSync("gh", args, {
    encoding: "utf8",
    timeout: GH_TIMEOUT_MS,
    ...options,
  }).trim();
}
function defaultGit(args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    timeout: GH_TIMEOUT_MS,
  }).trim();
}
function defaultSleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
export const deps = {
  gh: defaultGh,
  git: defaultGit,
  sleep: defaultSleep,
  now: () => Date.now(),
  tier: devTipTier,
};
const gh = (args, options) => deps.gh(args, options);
const git = (args) => deps.git(args);
const lines = (text) => (text ? text.split("\n") : []);

function summary(text) {
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  }
}

function devCiGreen(sha) {
  const problems = [];
  for (const workflow of REQUIRED_WORKFLOWS) {
    const runs = JSON.parse(
      gh([
        "run",
        "list",
        "--workflow",
        workflow,
        "--branch",
        HEAD,
        "--commit",
        sha,
        "--json",
        "databaseId,event,status,conclusion",
        "--limit",
        "20",
      ])
    );
    const problem = ciProblem(workflow, runs);
    if (problem) {
      problems.push(problem);
    }
  }
  return problems;
}

const today = () => new Date().toISOString().slice(0, 10);

/**
 * Returns { skip } or { sha, title, body, missing }. With waitForCi, a slot
 * that finds dev CI still running polls until it finishes, following dev's
 * head as merges land, for at most ciWaitMs (#2849). The promotion PR's head is
 * the dev branch, so only dev's current head can be promoted and armed.
 */
function plan({ waitForCi = false } = {}) {
  git(["fetch", "--quiet", "origin", BASE, HEAD]);
  const range = `origin/${BASE}..origin/${HEAD}`;
  if (Number(git(["rev-list", "--count", range])) === 0) {
    return { skip: "dev is not ahead of staging." };
  }
  let sha = git(["rev-parse", `origin/${HEAD}`]);
  let ci = devCiGreen(sha);
  const deadline = deps.now() + (waitForCi ? ciWaitMs(process.env) : 0);
  while (onlyPending(ci) && deps.now() < deadline) {
    deps.sleep(CI_POLL_MS);
    git(["fetch", "--quiet", "origin", HEAD]);
    sha = git(["rev-parse", `origin/${HEAD}`]);
    ci = devCiGreen(sha);
  }
  if (ci.length > 0) {
    const waited = waitForCi && onlyPending(ci) ? " after waiting" : "";
    return {
      skip: `dev CI is not green${waited}.\n- ${ci.join("\n- ")}`,
      disarm: !onlyPending(ci),
    };
  }
  const total = Number(git(["rev-list", "--count", range]));
  const commits = parseFirstParent(
    lines(git(["log", "--first-parent", "--format=%H%x09%P%x09%s", range]))
  );
  const odd = unrecognisedCommits(commits);
  if (odd.length > 0) {
    return {
      disarm: true,
      skip: `Refusing to arm: ${odd.length} first-parent commit(s) on dev are not a two-parent "Merge pull request #N from" merge, so their PR tier was not checked. Only merge commits are allowed on dev; the owner decides.\n- ${odd.map(describeCommit).join("\n- ")}`,
    };
  }
  const fetched = new Map();
  const pulls = pullNumbers(commits.map((commit) => commit.subject)).map(
    (number) => {
      const pr = JSON.parse(
        gh([
          "pr",
          "view",
          String(number),
          "--json",
          "number,title,labels,body,headRefOid,changedFiles,state,mergeCommit",
        ])
      );
      fetched.set(number, pr);
      return { ...pr, computedTier: recomputeTier(number, pr.changedFiles) };
    }
  );
  const wrong = mismatchedMerges(commits, fetched);
  if (wrong.length > 0) {
    return {
      disarm: true,
      skip: `Refusing to arm: ${wrong.length} commit(s) name a pull request that is not merged by that commit.\n- ${wrong.map(describeCommit).join("\n- ")}`,
    };
  }
  const migrations = migrationsFromDiff(
    lines(
      git([
        "diff",
        "--name-status",
        `origin/${BASE}...origin/${HEAD}`,
        "--",
        "*alembic/versions/*.py",
      ])
    )
  );
  const body = buildBody({
    date: today(),
    sha,
    pulls,
    migrations,
    unlistedCommits: pulls.length === 0 ? total : 0,
  });
  return {
    sha,
    body,
    title: `release: promote dev to staging (${today()})`,
    missing: missingSecurityReview(pulls),
  };
}

function disableAuto(number) {
  try {
    gh(["pr", "merge", String(number), "--disable-auto"]);
  } catch {
    // It may already be off; the re-read below is the real check.
  }
  const state = JSON.parse(
    gh(["pr", "view", String(number), "--json", "autoMergeRequest"])
  );
  if (state.autoMergeRequest) {
    throw new Error(
      `Auto-merge is STILL armed on PR #${number}; disable it by hand now.`
    );
  }
}

/** A skipped run must leave nothing armed on an existing promotion PR. */
function disarmOpenPromotion() {
  if (process.env.DRY_RUN === "true") {
    return;
  }
  const open = JSON.parse(
    gh([
      "pr",
      "list",
      "--base",
      BASE,
      "--head",
      HEAD,
      "--state",
      "open",
      "--json",
      "number",
    ])
  );
  for (const { number } of open) {
    disableAuto(number);
  }
}

export const ARM_ATTEMPTS = 6;
export const ARM_RETRY_MS = 30_000;
// GitHub refuses enablePullRequestAutoMerge while the PR's checks are still
// being created or are pending ("Pull request is in unstable status", #3734).
// That clears by itself, so it is retried; every other error is final.
const ARM_RETRYABLE = /unstable status|unknown mergeable/iu;
// With every required check already green GitHub has nothing to wait for and
// refuses auto-merge: the PR is mergeable now.
const ARM_CLEAN = /clean status/iu;

/** "armed", "merged" (gh merged it at once) or "" when neither. */
const armState = (number) => {
  const view = JSON.parse(
    gh(["pr", "view", String(number), "--json", "autoMergeRequest,state"])
  );
  if (view.state === "MERGED") {
    return "merged";
  }
  return view.autoMergeRequest ? "armed" : "";
};

const mergeArgs = (number, sha, auto) => [
  "pr",
  "merge",
  String(number),
  ...(auto ? ["--auto"] : []),
  "--merge",
  "--match-head-commit",
  sha,
];

/**
 * Arms auto-merge and proves it is on. Retries while GitHub reports the PR as
 * not ready yet; a clean PR is merged directly (staging only, and that is what
 * auto-merge would do). Throws, loudly, when it cannot be armed.
 */
function arm(number, sha) {
  let lastError;
  for (let attempt = 1; attempt <= ARM_ATTEMPTS; attempt += 1) {
    try {
      gh(mergeArgs(number, sha, true));
      const state = armState(number);
      if (state) {
        return state;
      }
      lastError = new Error("gh reported success but autoMergeRequest is null");
    } catch (error) {
      lastError = error;
      const text = String(error.message);
      if (ARM_CLEAN.test(text)) {
        // Irreversible, so re-check dev (still green, same tip) first.
        const check = plan();
        if (check.skip || check.missing.length > 0 || check.sha !== sha) {
          throw new Error(
            `PR #${number} is clean but dev changed or went red before the direct merge: ${check.skip ?? "head moved or Security review missing"}`
          );
        }
        gh(mergeArgs(number, sha, false));
        console.log(
          `Promotion PR #${number} was already clean; merged directly.`
        );
        return "merged";
      }
      if (!ARM_RETRYABLE.test(text)) {
        break;
      }
    }
    if (attempt < ARM_ATTEMPTS) {
      deps.sleep(ARM_RETRY_MS);
    }
  }
  const message = `Could not arm auto-merge on promotion PR #${number}: ${String(lastError.message).split("\n")[0]}`;
  console.log(`::error::${message}`);
  throw new Error(message);
}

function upsertPr(planned) {
  const open = JSON.parse(
    gh([
      "pr",
      "list",
      "--base",
      BASE,
      "--head",
      HEAD,
      "--state",
      "open",
      "--json",
      "number",
    ])
  );
  if (open.length > 0) {
    gh([
      "pr",
      "edit",
      String(open[0].number),
      "--title",
      planned.title,
      "--body",
      planned.body,
    ]);
    return open[0].number;
  }
  const url = gh([
    "pr",
    "create",
    "--base",
    BASE,
    "--head",
    HEAD,
    "--title",
    planned.title,
    "--body",
    planned.body,
  ]);
  return Number(url.split("/").pop());
}

/**
 * A failed lookup refuses and goes red, but must not leave an earlier armed
 * promotion PR armed for this run (#3449). If the disarm fails too, the caller
 * still rethrows the original error; this says where the owner will see that a
 * promotion PR may be left armed.
 */
function disarmAfterFailedLookup() {
  try {
    disarmOpenPromotion();
  } catch (disarmError) {
    const reason =
      disarmError instanceof Error ? disarmError.message : String(disarmError);
    const note = `Could not disarm the open promotion PR after a failed lookup (${reason}); check it by hand.`;
    console.log(`::error::${note}`);
    summary(note);
  }
}

/** True (and says why) when this slot has nothing to do or must wait. */
function skipIdleSlot() {
  // Git-only check first: most hourly slots find nothing new, and need no API call.
  git(["fetch", "--quiet", "origin", BASE, HEAD]);
  const range = `origin/${BASE}..origin/${HEAD}`;
  if (Number(git(["rev-list", "--count", range])) === 0) {
    summary("Promotion skipped: dev is not ahead of staging.");
    return true;
  }
  const busy = stagingBusy();
  if (busy.length > 0) {
    summary(
      `Promotion skipped: a staging deploy or smoke is still running; the next slot retries.\n- ${busy.join("\n- ")}`
    );
    return true;
  }
  return false;
}

// Whether this run should go on: the gate, the token and the idle slot.
function shouldPromote() {
  const decision = gate(process.env);
  if (!decision.run) {
    summary(`Promotion skipped: ${decision.reason}`);
    return false;
  }
  if (process.env.DRY_RUN !== "true" && !process.env.GH_TOKEN) {
    throw new Error(
      "PROMOTE_STAGING_TOKEN is missing. Add a fine-grained token as that repository secret (see docs/operations/staging-promotion-automation.md)."
    );
  }
  return !(process.env.DRY_RUN !== "true" && skipIdleSlot());
}

// The first plan, or null when there is nothing to promote.
function firstPlan() {
  let first;
  try {
    first = plan({ waitForCi: true });
  } catch (error) {
    disarmAfterFailedLookup();
    throw error;
  }
  if (first.skip) {
    summary(`Promotion skipped: ${first.skip}`);
    if (first.disarm) {
      disarmOpenPromotion();
    }
    return null;
  }
  return first;
}

function armWithRecheck(number, first) {
  try {
    // Re-check: dev may have moved or gone red while we were arming.
    let armed = first;
    const again = plan();
    if (again.skip || again.missing.length > 0) {
      disableAuto(number);
      summary(
        `Promotion PR #${number}: auto-merge disabled because the re-check failed (${again.skip ?? "risk:high PR without Security review"}).`
      );
      return;
    }
    if (again.sha !== first.sha) {
      gh([
        "pr",
        "edit",
        String(number),
        "--title",
        again.title,
        "--body",
        again.body,
      ]);
      if (arm(number, again.sha) === "merged") {
        summary(
          `Promotion PR #${number} merged at once (head ${again.sha.slice(0, 9)}).`
        );
        return;
      }
      armed = again;
    }
    gh([
      "pr",
      "edit",
      String(number),
      "--body",
      `${armed.body}\n\nAuto-merge armed at head \`${armed.sha}\`.`,
    ]);
    summary(
      `Promotion PR #${number} is ready with auto-merge armed (head ${armed.sha.slice(0, 9)}).`
    );
  } catch (error) {
    try {
      disableAuto(number);
      summary(
        `Promotion PR #${number}: auto-merge disabled after an error: ${error.message}`
      );
    } catch (disableError) {
      summary(`Promotion PR #${number}: ${disableError.message}`);
    }
    throw error;
  }
}

function main() {
  assertStagingOnly();
  if (!shouldPromote()) return;
  const first = firstPlan();
  if (first === null) return;
  if (process.env.DRY_RUN === "true") {
    summary(`${first.title}\n\n${first.body}`);
    return;
  }
  const number = upsertPr(first);
  if (first.missing.length > 0) {
    disableAuto(number);
    console.log(
      `::warning::Promotion PR #${number} was NOT armed: risk:high PR(s) without a Security review need the owner.`
    );
    summary(
      `Promotion PR #${number} updated but auto-merge was NOT armed: risk:high PR(s) ${first.missing.map((n) => `#${n}`).join(", ")} lack a Security review section. The owner decides.`
    );
    return;
  }
  if (arm(number, first.sha) === "merged") {
    summary(
      `Promotion PR #${number} merged at once (head ${first.sha.slice(0, 9)}).`
    );
    return;
  }
  armWithRecheck(number, first);
}

export { main };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
