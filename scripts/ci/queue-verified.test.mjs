import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { requiredChecks } from "./promotion-checks.mjs";
import {
  MERGE_GROUP_WORKFLOWS,
  queueGroupsAllGreen,
  queueVerified,
} from "./queue-verified.mjs";

const SHA = "d".repeat(40);
const RULESETS_TEXT = readFileSync(
  new URL("../../infra/github/rulesets.json", import.meta.url),
  "utf8"
);
const CHECKS = requiredChecks(JSON.parse(RULESETS_TEXT));

/** The rulesets with a merge_queue rule on dev (the file has none until the queue is on). */
function withQueue(strategy) {
  const rulesets = JSON.parse(RULESETS_TEXT);
  const list = Array.isArray(rulesets) ? rulesets : rulesets.rulesets;
  const dev = list.find((ruleset) =>
    ruleset.conditions?.ref_name?.include?.includes("refs/heads/dev")
  );
  dev.rules = dev.rules.filter((rule) => rule.type !== "merge_queue");
  if (strategy)
    dev.rules.push({
      type: "merge_queue",
      parameters: { grouping_strategy: strategy },
    });
  return JSON.stringify(rulesets);
}
const QUEUE_TEXT = withQueue("ALLGREEN");
const ALL_GREEN = /ALLGREEN/u;
const NAME_LINE = /^name: /mu;
const NO_RUN = /no successful merge-queue run/u;

const gitWith = (text) => (args) => {
  if (args[0] === "show" && args[1] === `${SHA}:infra/github/rulesets.json`)
    return text;
  throw new Error(`unexpected git ${args.join(" ")}`);
};
const git = gitWith(QUEUE_TEXT);

/** The two GitHub lookups: workflow runs of the merge_group event, then check-runs. */
function gh({
  runs = MERGE_GROUP_WORKFLOWS.map((path) => [path, "success"]),
  checks = CHECKS.map(({ name, appId }) => [name, "success", appId]),
} = {}) {
  return (args) => {
    const path = args.at(2);
    if (path.includes("/actions/runs?")) {
      assert.ok(
        path.includes(`head_sha=${SHA}`) && path.includes("event=merge_group")
      );
      return runs.map((row) => row.join("\t")).join("\n");
    }
    assert.ok(path.includes(`/commits/${SHA}/check-runs`));
    return checks.map((row) => row.join("\t")).join("\n");
  };
}

const ask = (overrides) =>
  queueVerified({
    git,
    gh: gh(),
    repository: "Marcus100/grenmet",
    sha: SHA,
    ...overrides,
  });

test("a commit the merge queue tested, with every required check green, is verified", () => {
  assert.equal(ask().verified, true);
});

test("the queue must group ALLGREEN, and the dev ruleset must have a queue rule", () => {
  assert.equal(queueGroupsAllGreen(JSON.parse(QUEUE_TEXT)), true);
  for (const text of [withQueue("HEADGREEN"), withQueue(null), RULESETS_TEXT]) {
    const result = ask({ git: gitWith(text) });
    assert.equal(result.verified, false);
    assert.match(result.reason, ALL_GREEN);
  }
});

test("runs are matched by workflow path, not by name", () => {
  const renamed = MERGE_GROUP_WORKFLOWS.map(() => ["CI", "success"]);
  assert.equal(ask({ gh: gh({ runs: renamed }) }).verified, false);
});

test("a commit with no merge-queue run (the queue is off) runs every check", () => {
  const result = ask({ gh: gh({ runs: [] }) });
  assert.equal(result.verified, false);
  assert.match(result.reason, NO_RUN);
});

test("a failed, cancelled or missing queue workflow runs every check", () => {
  for (const state of ["failure", "cancelled", "in_progress"]) {
    const runs = MERGE_GROUP_WORKFLOWS.map((path, index) => [
      path,
      index === 0 ? state : "success",
    ]);
    const result = ask({ gh: gh({ runs }) });
    assert.equal(result.verified, false, state);
    assert.match(result.reason, NO_RUN);
  }
  const missing = MERGE_GROUP_WORKFLOWS.slice(1).map((path) => [
    path,
    "success",
  ]);
  assert.equal(ask({ gh: gh({ runs: missing }) }).verified, false);
});

test("a queue run is not enough when a required check did not pass", () => {
  const [first, ...rest] = CHECKS;
  const passing = rest.map(({ name, appId }) => [name, "success", appId]);
  for (const checks of [
    [[first.name, "failure", first.appId], ...passing],
    passing,
  ]) {
    const result = ask({ gh: gh({ checks }) });
    assert.equal(result.verified, false);
    assert.match(result.reason, new RegExp(first.name, "u"));
  }
});

test("a lookup error runs every check", () => {
  const result = ask({
    gh: () => {
      throw new Error("API unavailable");
    },
  });
  assert.equal(result.verified, false);
});

test("the workflow paths are real workflow files", () => {
  for (const path of MERGE_GROUP_WORKFLOWS)
    assert.match(readFileSync(path, "utf8"), NAME_LINE, path);
});
