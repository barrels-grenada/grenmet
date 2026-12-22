// Reads the log of scripts/testing/staging-local.sh and says, in words, how the run
// went (#4367). The job in .github/workflows/e2e.yml is report-only, so it ends green
// whatever happens here; this is what keeps a red run from being read as a good one.
//
// Three results, and the first line of the job summary is always one of them:
//   PASSED       the script exited 0: every journey that ran passed
//   FAILED       the journeys ran and at least one failed (or flaked)
//   DID NOT RUN  the stack did not start, or no journey reported: nothing was checked
//
// Usage: node scripts/ci/staging-local-result.mjs <log-file> <exit-status> [skip-summary-file]
//   Writes the summary to $GITHUB_STEP_SUMMARY (stdout when unset) and a workflow
//   annotation to stdout. Always exits 0.

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// The script prints this phase line just before it starts Playwright.
const STACK_UP = /^== \[\d+s\] tests\/staging against the local stack$/mu;
// One line per attempt from tests/staging/safe-list-reporter.ts: "<status> [<project>] <title>".
const RESULT_LINE =
  /^(ok|failed|timedOut|interrupted|skipped|flaky) \[[^\]]+\] (.+?)(?: \(retry #\d+\))?$/gmu;
const BAD = new Set(["failed", "timedOut", "interrupted"]);
const MAX_TITLES = 25;
const NEWLINE = /\r?\n/u;
const DIGITS = /^\d+$/u;

/** Counts and failed titles from the log text. */
export function readLog(text) {
  const failed = new Set();
  const passed = new Set();
  const skipped = new Set();
  for (const [, status, title] of text.matchAll(RESULT_LINE)) {
    if (BAD.has(status)) failed.add(title);
    else if (status === "ok") passed.add(title);
    else if (status === "skipped") skipped.add(title);
  }
  // A journey that failed and then passed on a retry is a flake: it still fails the run.
  for (const title of failed) passed.delete(title);
  return {
    stackStarted: STACK_UP.test(text),
    failed: [...failed],
    passed: passed.size,
    skipped: skipped.size,
  };
}

const OUTCOME = /^([^=]+)=(.*)$/u;
const WHITESPACE = /\s+/u;

/**
 * The set-up steps that did not succeed, from "name=outcome ..." (the workflow
 * passes `steps.<id>.outcome` of each). A step that did not run has an empty or
 * skipped outcome and is not named: the step before it is.
 */
export function failedSetup(text) {
  const failed = [];
  for (const pair of text.trim().split(WHITESPACE)) {
    const match = OUTCOME.exec(pair);
    if (match && (match[2] === "failure" || match[2] === "cancelled"))
      failed.push(match[1].replaceAll("_", " "));
  }
  return failed;
}

/**
 * The result: { result, headline, titles, lines }. `log` is the text or undefined
 * when there is none; `status` the script's exit status (a number, or undefined
 * when the step left none).
 */
export function judge(log, status, setupFailed = []) {
  if (setupFailed.length > 0)
    return {
      result: "DID NOT RUN",
      headline: `the set-up step "${setupFailed.join('", "')}" failed, so no journey ran`,
      titles: [],
    };
  if (log === undefined || log === "")
    return {
      result: "DID NOT RUN",
      headline: "no log of the run was found, so no journey ran",
      titles: [],
    };
  const seen = readLog(log);
  if (!seen.stackStarted)
    return {
      result: "DID NOT RUN",
      // No status means the step never finished: its time limit ended it.
      headline:
        status === undefined
          ? "the time limit was reached before the stack was up, so no journey ran"
          : "the stack did not start, so no journey ran",
      titles: [],
    };
  // The run step writes its status when the script ends. None means the step was
  // cut off (its time limit) or died: what the log shows is all that is known.
  if (status === undefined) {
    const cut = "the time limit was reached";
    if (seen.failed.length > 0)
      return {
        result: "FAILED",
        headline: `${cut}; ${seen.failed.length} journey(s) had failed, ${seen.passed} passed, the rest did not run`,
        titles: seen.failed,
      };
    if (seen.passed > 0)
      return {
        result: "FAILED",
        headline: `${cut} after ${seen.passed} journey(s) passed; the rest did not run`,
        titles: [],
      };
    return {
      result: "DID NOT RUN",
      headline: `${cut} before any journey reported a result`,
      titles: [],
    };
  }
  if (seen.failed.length > 0)
    return {
      result: "FAILED",
      headline: `${seen.failed.length} journey(s) failed; ${seen.passed} passed, ${seen.skipped} skipped`,
      titles: seen.failed,
    };
  if (status === 0 && seen.passed > 0)
    return {
      result: "PASSED",
      headline: `all journeys passed (${seen.passed} passed, ${seen.skipped} skipped)`,
      titles: [],
    };
  if (seen.passed === 0 && seen.failed.length === 0)
    return {
      result: "DID NOT RUN",
      headline:
        "the stack started but no journey reported a result, so none was checked",
      titles: [],
    };
  return {
    result: "FAILED",
    headline: `the run ended with status ${status ?? "unknown"} although no journey is named as failed (a run-level error); ${seen.passed} passed`,
    titles: [],
  };
}

/** The job summary text; its first line is the result. */
export function summary(judged, skipText = "") {
  const lines = [`### ${judged.result}: ${judged.headline}`, ""];
  lines.push(
    "Staging journeys on a stack built from this pull request. A report only: the check stays green, so read this line, not the colour."
  );
  if (judged.titles.length > 0) {
    lines.push("", "Journeys that failed:", "");
    for (const title of judged.titles.slice(0, MAX_TITLES))
      lines.push(`- ${title}`);
    if (judged.titles.length > MAX_TITLES)
      lines.push(`- and ${judged.titles.length - MAX_TITLES} more`);
  }
  if (skipText.trim()) lines.push("", skipText.trim());
  return `${lines.join("\n")}\n`;
}

/** The workflow annotation, on one line (`%0A` is a newline). */
export function annotation(judged) {
  const level = judged.result === "PASSED" ? "notice" : "warning";
  const text = [
    `${judged.result}: ${judged.headline}`,
    ...judged.titles.slice(0, 10),
  ]
    .join("%0A")
    .replace(NEWLINE, " ");
  return `::${level} title=Staging journeys (local stack)::${text}`;
}

function main() {
  const [logPath, statusText, skipPath] = process.argv.slice(2);
  const setupFailed = failedSetup(process.env.SETUP_OUTCOMES ?? "");
  const log =
    logPath && existsSync(logPath) ? readFileSync(logPath, "utf8") : undefined;
  const status = DIGITS.test(statusText ?? "") ? Number(statusText) : undefined;
  const judged = judge(log, status, setupFailed);
  const skipText =
    skipPath && existsSync(skipPath) ? readFileSync(skipPath, "utf8") : "";
  const text = summary(judged, skipText);
  const target = process.env.GITHUB_STEP_SUMMARY;
  if (target) appendFileSync(target, text);
  else process.stdout.write(text);
  process.stdout.write(`${annotation(judged)}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    // Never fail the job from here; say what happened.
    process.stdout.write(
      `::warning title=Staging journeys (local stack)::DID NOT RUN: the result could not be read (${error.message})\n`
    );
  }
}
