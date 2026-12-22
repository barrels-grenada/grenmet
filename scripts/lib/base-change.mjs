// Refuses a merge when the PR's base branch changed after CI ran on its head
// (#3221). A PR can get green checks against staging and be retargeted to dev;
// the CI workflows do not run on `edited`, so those checks would still count.
//
// Pure of other repo modules on purpose: land.mjs imports the merge hook, so
// the hook must be able to import this file without a circular import.
//
// The guard compares the newest `base_ref_changed` timeline event with each
// required workflow's runs on this PR's head, by `created_at` (the trigger
// time). `run_started_at` is not used: a re-run (by hand or auto-rerun.yml)
// moves it forward but replays the original event payload, so a re-run says
// nothing about the new base. Only a new push or a close and reopen creates a
// run that sees the new base.

// Workflows that produce the required status contexts (except the
// pull-request-only ones in scripts/ci/promotion-checks.mjs PR_ONLY_CHECKS) of infra/github/
// rulesets.json (api-client, Biome Check, Build Web Apps, CI Success,
// Dependency review, Peer Dependencies, Type Check). A test keeps this list in
// step.
export const REQUIRED_WORKFLOWS = [
  "CI",
  "CI — Web Apps",
  "API Client Generation",
  "Dependency review",
];
export const BASE_CHANGED_ADVICE =
  "base changed after CI; push a commit, or close and reopen the PR";

const TEXT_LIMIT = 200;

function readJson(gh, args, what) {
  const result = gh(args);
  if (result.status !== 0)
    throw new Error(
      `${what} failed: ${String(result.stderr ?? "")
        .split("\n")[0]
        .slice(0, TEXT_LIMIT)}`
    );
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Error(`${what} did not return JSON`);
  }
}

function timeOf(text) {
  const time = Date.parse(text ?? "");
  return Number.isNaN(time) ? null : time;
}

function onThisPull(run, number) {
  return (
    Array.isArray(run?.pull_requests) &&
    run.pull_requests.some((pull) => pull?.number === number)
  );
}

/**
 * "" when the base did not change after CI, else the reason to refuse. Any
 * read or parse failure is a refusal: fail closed. `gh` is `(args) =>
 * {status, stdout, stderr}`.
 */
export function baseChangeProblem(number, repo, head, gh) {
  try {
    const events = readJson(
      gh,
      [
        "api",
        `repos/${repo}/issues/${number}/timeline?per_page=100`,
        "--paginate",
        "--slurp",
      ],
      "reading the PR timeline"
    ).flat();
    const changes = events
      .filter((event) => event?.event === "base_ref_changed")
      .map((event) => timeOf(event.created_at));
    if (changes.length === 0) return "";
    if (changes.includes(null)) return "a base change has no readable time";
    const changedAt = Math.max(...changes);
    const runs = readJson(
      gh,
      [
        "api",
        `repos/${repo}/actions/runs?head_sha=${head}&event=pull_request&per_page=100`,
      ],
      "reading the CI runs for the head"
    ).workflow_runs;
    const list = Array.isArray(runs) ? runs : [];
    const missing = REQUIRED_WORKFLOWS.filter(
      (name) =>
        !list.some(
          (run) =>
            run?.name === name &&
            run.head_sha === head &&
            onThisPull(run, number) &&
            (timeOf(run.created_at) ?? -1) > changedAt
        )
    );
    return missing.length === 0
      ? ""
      : `${BASE_CHANGED_ADVICE} (no run after the change for: ${missing.join(", ")})`;
  } catch (error) {
    return `the base-change check failed (${error instanceof Error ? error.message : String(error)}); a PR retargeted after CI cannot be ruled out`;
  }
}
