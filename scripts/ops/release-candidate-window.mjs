// Decides whether a release candidate summary run posts or skips (owner
// decision, 21 Dec 2026: two release windows a day, docs/scrum.md -> Release).
// Pure logic; .github/workflows/release-candidate-summary.yml gathers the
// inputs with `gh` and calls the CLI at the bottom. The morning window always
// posts (one comment per Grenada day). The afternoon window posts only when
// staging moved since the morning summary and no release for the current
// staging sha is in flight or done.
import { readFileSync } from "node:fs";

export const WINDOWS = ["morning", "afternoon"];

export function markerFor(today, window) {
  // The morning marker keeps its pre-21-Dec form so today's comments still match.
  return window === "morning"
    ? `<!-- release-candidate-summary:${today} -->`
    : `<!-- release-candidate-summary:${today}:${window} -->`;
}

const RE_SHA_ROW = /Staging commit \| `([0-9a-f]{40})`/u;

const RE_READY_ROW = /Release readiness \| (PASS|FAIL)/u;

// True when the summary's readiness row says PASS (the candidate was approvable).
export function summaryPassed(body) {
  const m = RE_READY_ROW.exec(body ?? "");
  return m ? m[1] === "PASS" : false;
}

// The staging sha a summary body names, or null.
export function summarySha(body) {
  const m = RE_SHA_ROW.exec(body ?? "");
  return m ? m[1] : null;
}

/**
 * @param {object} input
 * @param {string} input.window "morning" | "afternoon"
 * @param {string} input.today Grenada date, YYYY-MM-DD
 * @param {string} input.stagingSha current staging head
 * @param {string[]} input.botBodies bodies of github-actions[bot] comments on the tracking issue
 * @param {string[]} input.mainPrHeadShas head shas of MERGED PRs into main (released). An open
 *   release PR is deliberately not a skip reason: its head is the moving staging branch, so an
 *   hourly cut can move it past the sha the owner approved; the owner merges it with
 *   --match-head-commit <approved sha>, and a newer staging sha still gets its own summary.
 * @param {boolean} [input.readyNow] release-readiness passes now for the staging sha
 * @param {number} input.ahead commits on staging not yet in production
 * @returns {{action: "post" | "skip", reason: string}}
 */
export function decide(input) {
  const { window, today, stagingSha, botBodies, mainPrHeadShas, ahead } = input;
  if (!WINDOWS.includes(window)) {
    throw new Error(`unknown window: ${window}`);
  }
  const marker = markerFor(today, window);
  if (botBodies.some((b) => b.includes(marker))) {
    return {
      action: "skip",
      reason: `the ${window} summary for ${today} is already posted`,
    };
  }
  if (window === "morning") {
    return { action: "post", reason: "morning window always posts" };
  }
  const morning = botBodies.find((b) =>
    b.includes(markerFor(today, "morning"))
  );
  if (morning && summarySha(morning) === stagingSha) {
    if (summaryPassed(morning)) {
      return {
        action: "skip",
        reason: `nothing new reached staging since the morning summary (${stagingSha})`,
      };
    }
    // Same commit, but the morning summary was NOT READY: post again only if
    // readiness passes now.
    if (input.readyNow !== true) {
      return {
        action: "skip",
        reason: `morning summary for ${stagingSha} was not ready and still is not`,
      };
    }
  }
  if (mainPrHeadShas.includes(stagingSha)) {
    return {
      action: "skip",
      reason: `staging ${stagingSha} is already released (a merged PR into main carries it)`,
    };
  }
  if (ahead === 0) {
    return {
      action: "skip",
      reason: "nothing on staging is newer than production",
    };
  }
  return { action: "post", reason: "staging moved since the morning summary" };
}

// CLI: reads the JSON input from the file named by argv[2], prints the decision.
if (import.meta.url === `file://${process.argv[1]}`) {
  const input = JSON.parse(readFileSync(process.argv[2], "utf8"));
  process.stdout.write(`${JSON.stringify(decide(input))}\n`);
}
