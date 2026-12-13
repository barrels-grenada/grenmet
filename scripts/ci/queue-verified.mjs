// A merge queue (#3268, #3279) tests the exact commit that lands on dev: the
// merge_group run's head commit becomes the dev head. The dev push run then
// tests the same commit a second time (#3286). This decides whether the push run
// may reuse the queue's result instead.
//
// It answers "verified" only when BOTH hold for the pushed commit:
//   1. each CI workflow has a successful run of the `merge_group` event on this
//      very commit (not a pull request run: that tested a merge result, not this
//      commit), and
//   2. every check the dev ruleset requires has a successful run on it, by the
//      GitHub App the ruleset names (the lookup promotion uses).
// Anything else (no merge-group run, so the queue is off or the commit landed
// another way; a failed, missing or cancelled check; an API error) answers "not
// verified" and the full suite runs: it fails towards running more, never fewer.
// It also needs the dev ruleset to carry a merge_queue rule that groups ALLGREEN.
// Until the merge queue is on, no commit has a merge_group run, so this is a no-op.

import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { requiredChecks, verifyChecks } from "./promotion-checks.mjs";

// The file of every workflow that runs on merge_group and feeds a required check.
// Runs are matched by `.path`, not by `name`, which a rename or a same-named
// workflow would change.
export const MERGE_GROUP_WORKFLOWS = [
  ".github/workflows/ci-api.yml",
  ".github/workflows/ci-web.yml",
  ".github/workflows/ci-api-client.yml",
];

/**
 * The queue only proves the landing commit when it groups ALLGREEN: with
 * HEADGREEN a commit can land when only the group's head passed. Read from the
 * dev ruleset of the commit itself; no merge_queue rule means not verified.
 */
export function queueGroupsAllGreen(rulesets) {
  const list = Array.isArray(rulesets) ? rulesets : rulesets.rulesets;
  const dev = list.find((ruleset) =>
    ruleset.conditions?.ref_name?.include?.includes("refs/heads/dev")
  );
  const rule = dev?.rules.find((candidate) => candidate.type === "merge_queue");
  return rule?.parameters?.grouping_strategy === "ALLGREEN";
}

export function queueVerified({ git, gh, repository, sha }) {
  try {
    const runs = gh([
      "api",
      "--paginate",
      `repos/${repository}/actions/runs?head_sha=${sha}&event=merge_group&per_page=100`,
      "--jq",
      ".workflow_runs[] | [.path, (.conclusion // .status)] | @tsv",
    ])
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split("\t"));
    const missing = MERGE_GROUP_WORKFLOWS.filter(
      (path) =>
        !runs.some(
          ([runPath, conclusion]) =>
            runPath === path && conclusion === "success"
        )
    );
    if (missing.length)
      throw new Error(
        `no successful merge-queue run of ${missing.join(", ")} on ${sha}`
      );
    const rulesets = JSON.parse(
      git(["show", `${sha}:infra/github/rulesets.json`])
    );
    if (!queueGroupsAllGreen(rulesets))
      throw new Error(
        "the dev merge queue rule does not group ALLGREEN (or is absent)"
      );
    verifyChecks(sha, requiredChecks(rulesets), gh, repository);
    return {
      verified: true,
      reason: `commit ${sha} passed the merge queue and every required check`,
    };
  } catch (error) {
    return {
      verified: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

const run = (command) => (args) =>
  execFileSync(command, args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = queueVerified({
    git: run("git"),
    gh: run("gh"),
    repository: process.env.GITHUB_REPOSITORY,
    sha: process.env.GITHUB_SHA,
  });
  console.log(
    result.verified
      ? `Reusing the merge queue's checks: ${result.reason}.`
      : `Running every check: ${result.reason}`
  );
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `verified=${result.verified}\n`);
}
