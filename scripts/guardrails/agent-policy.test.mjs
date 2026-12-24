// The git policy agents act on (where work lands, who merges, when a staging
// promotion PR is opened) is stated in several files that each tool reads on
// its own: the root AGENTS.md, the workflow and roles docs, the release
// runbook and the commit and release skills. They drifted once: roles.md
// suspended an authorization that the commit and release skills still
// granted, and a skill's failure path still said to push dev. This keeps
// every statement on the same policy and keeps the ruleset snapshot that
// enforces part of it present and wired into CI.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (relativePath) =>
  readFileSync(join(repoRoot, relativePath), "utf8");

const POLICY_FILES = [
  "AGENTS.md",
  "docs/agents/workflow.md",
  "docs/agents/roles.md",
  "docs/agents/routines.md",
  "docs/operations/release-runbook.md",
  ".claude/skills/commit/SKILL.md",
  ".claude/skills/release/SKILL.md",
  // These restate part of the policy (how flow is measured, how the hooks
  // enforce it, what the commit skill should do), so they must not drift back.
  "docs/agents/factory.md",
  "docs/agent-configuration-guide.md",
  ".claude/skills/commit/evals/triggers.md",
];
// Files that state the whole landing and promotion policy, not just part of it.
const PARTIAL_POLICY_FILES = [
  "docs/agents/routines.md",
  "docs/agents/factory.md",
  "docs/agent-configuration-guide.md",
  ".claude/skills/commit/evals/triggers.md",
];
const FULL_POLICY_FILES = POLICY_FILES.filter(
  (file) => !PARTIAL_POLICY_FILES.includes(file)
);
// Retired wording, each paired with what replaced it. "push dev" is retired in
// every affirmative form; a negated form ("never push dev") states the policy.
const RETIRED = [
  [
    /push `dev` directly/u,
    "agents open a PR into `dev` and merge it once CI is green and the review is clean",
  ],
  [
    /(?<!never |not )push(?:es|ing)? (?:`dev`|dev)\b/iu,
    "agents open a PR into `dev` and merge it once CI is green and the review is clean",
  ],
  [
    /direct (?:`dev`|dev) push/iu,
    "agents open a PR into `dev` and merge it once CI is green and the review is clean",
  ],
  [
    /merges? (?:(?:the |all |any )?(?:completed |finished |task )*branch(?:es)? )?into (?:a |the )?local `?dev`?/iu,
    "the task branch is pushed and lands by PR into `dev`",
  ],
  [
    /Do not push feature branches/u,
    "pushing the task branch is the normal path",
  ],
  [/feature-to-dev PRs? unless/u, "a PR into `dev` is the normal path"],
  // #1991: the Codex GitHub connector is not connected, so a required Codex
  // review line made every agent-rules PR unmergeable by an agent.
  [
    /both review lines/iu,
    "agent-rules files are owner-merge after a clean `security-reviewer` pass",
  ],
  [
    /and a clean Codex review/iu,
    "agent-rules files are owner-merge after a clean `security-reviewer` pass",
  ],
  [
    /overrides the attended-session standing authorization/u,
    "dev → staging promotion keeps its standing authorization",
  ],
];
const LANDS_BY_PR = /(?:PR|pull request)s? (?:in)?to `dev`/u;
const AGENTS_MERGE_WHEN_GREEN = /CI\s+is\s+green[^.]*review/iu;
// Owner decision, 14 Nov 2026, amended 29 Nov 2026 (docs/scrum.md): agents keep
// landing work on dev, and the Scrum Master opens the dev → staging PR at the
// Tuesday 09:00 cut or when the owner asks. The earlier wording gave agents
// standing authorization to open it after every merge; it must not come back.
// Since 2-3 Dec 2026 promote-staging.yml cuts staging daily; the 29 Nov rule
// ("opened at the cut or when the owner asks") is retired.
const AUTOMATIC_PROMOTION = /promote-staging\.yml/u;
const STANDING_AUTHORIZATION = /standing (?:user )?authori[sz]ation/iu;
const PROMOTES_BY_AUTO_MERGE = /auto-merge/u;
const LIMITS_PRODUCTION = /(?:explicit|separate)[^.]*authori[sz]ation/iu;
const DRIFT_WORKFLOW_RUNS_CHECK =
  /scripts\/guardrails\/github-rulesets\.mjs --check/u;
const DRIFT_WORKFLOW_BRANCHES = /branches: \[main, staging, dev\]/u;
const SNAPSHOT_MENTION = /infra\/github\/rulesets\.json/u;
// Owner decision, 21 Nov 2026: agents merge every PR into dev, with two
// owner-merge lanes. Amended 27 Nov 2026 (#1991): the agent-rules lane is
// owner-merge too. Its second review line needed Codex's GitHub review, and the
// Codex connector is not connected to this repository, so no agent could ever
// satisfy it — every agent-rules PR was silently unmergeable. The agent still
// records a clean Claude security review for the exact head and alerts the
// owner. Neither the old "owner merges owner-only paths" rule nor a required
// Codex review line may come back.
const SECURITY_REVIEW_LINE = /Security review: no open findings \(/u;
const SECURITY_REVIEWER = /security-reviewer/u;
// The two lanes: agent rules (agent-merge with a security line, owner decision
// 3 Dec 2026, widened 24 Dec 2026) and enforcement files, the locks (owner-merge).
const SAFETY_FILE_RULE = /enforcement files?|agent-rules|owner-merge/iu;
const OWNER_MERGE_ENFORCEMENT = /Enforcement files[\s\S]{0,200}?owner-merge/u;
const AGENT_RULES_OWNER_MERGE = /this file are owner-merge/u;
const AGENT_RULES_SELF_MERGE =
  /this file also merge once the body has `Security review: no open findings/u;
const PHONE_ALERT = /phone alert/iu;
// #1990: two routine PRs went green and sat open and unmergeable for most of a
// day because every signal a run emits assumed the merge had happened. A PR is
// marked ready (a draft can never merge) and a PR left unmerged is reported.
const MARK_PR_READY = /gh pr ready/u;
const UNMERGED_IS_REPORTED = /not merged|left unmerged|could not merge/iu;
// The old wording sent every agent-limits PR to the owner by a vague list.
const RETIRED_OWNER_ONLY =
  /owner-only (?:files|paths) listed in `AGENTS\.md`/iu;
const HIGH_RISK_SECURITY_REVIEW = /risk:high[^.]*security-reviewer/iu;
const NEVER_MERGE_ANYTHING = /or merge anything/u;
const NO_EXTRA_SPENDING = /\$0 extra spending/u;
const NO_API_KEYS = /ANTHROPIC_API_KEY/u;

test("agent-rules files merge on a security line, enforcement files stay owner-merge, both with a phone alert", () => {
  const reviewPolicyFiles = [
    "AGENTS.md",
    "docs/agents/workflow.md",
    "docs/agents/roles.md",
    "docs/agents/routines.md",
    "docs/agents/factory.md",
    ".claude/skills/commit/SKILL.md",
    ".claude/skills/factory-improve/SKILL.md",
  ];
  for (const file of reviewPolicyFiles) {
    const text = read(file);
    assert.match(text, SAFETY_FILE_RULE, `${file}: names the safety-file rule`);
    assert.match(text, PHONE_ALERT, `${file}: names the phone alert`);
    assert.doesNotMatch(
      text,
      RETIRED_OWNER_ONLY,
      `${file}: name the agent-rules and enforcement lanes, not the old owner-only list`
    );
  }
  for (const file of [
    "docs/agents/workflow.md",
    ".claude/skills/commit/SKILL.md",
  ]) {
    const text = read(file);
    assert.match(text, SECURITY_REVIEW_LINE, `${file}: security review line`);
  }
  assert.match(read("AGENTS.md"), SECURITY_REVIEWER);
  assert.match(read("AGENTS.md"), OWNER_MERGE_ENFORCEMENT);
  assert.doesNotMatch(read("AGENTS.md"), AGENT_RULES_OWNER_MERGE);
  assert.match(read("AGENTS.md"), AGENT_RULES_SELF_MERGE);
  assert.match(read("AGENTS.md"), HIGH_RISK_SECURITY_REVIEW);
  assert.doesNotMatch(read("docs/agents/workflow.md"), NEVER_MERGE_ANYTHING);
  assert.match(read("docs/agents/factory.md"), NO_EXTRA_SPENDING);
  for (const file of ["docs/agents/factory.md", "docs/agents/routines.md"])
    assert.match(read(file), NO_API_KEYS, `${file}: no API keys in secrets`);
});

test("a PR is marked ready, and a PR left unmerged is reported, not left silent", () => {
  for (const file of [
    "docs/agents/workflow.md",
    "docs/agents/routines.md",
    ".claude/skills/commit/SKILL.md",
  ]) {
    const text = read(file);
    assert.match(
      text,
      MARK_PR_READY,
      `${file}: say to run gh pr ready (a draft PR can never merge)`
    );
  }
  for (const file of [
    "AGENTS.md",
    "docs/agents/workflow.md",
    "docs/agents/routines.md",
    "docs/agents/run-records.md",
    ".claude/skills/commit/SKILL.md",
  ]) {
    assert.match(
      read(file),
      UNMERGED_IS_REPORTED,
      `${file}: a PR the agent could not merge is reported, not left silent`
    );
  }
});

test("no policy file still states retired git policy", () => {
  for (const file of POLICY_FILES) {
    const text = read(file);
    for (const [pattern, replacement] of RETIRED) {
      const match = text.match(pattern);
      assert.equal(
        match,
        null,
        `${file} still says "${match?.[0]}"; the policy is now: ${replacement}`
      );
    }
  }
});

test("the retired-wording patterns catch affirmative variants and allow negated ones", () => {
  const affirmative = [
    "validate and push dev again.",
    "merges the task branch into local dev, pushes dev and arms",
    "then push `dev` directly.",
    "after a direct dev push,",
    "Merge completed task branches into local `dev`",
    "then merge completed branches into local `dev` in a clean checkout",
    "merges branches into local dev instead of opening PRs",
    "merges into local dev, pushes dev and arms the staging promotion",
  ];
  const negated = [
    "agents never push `dev` or merge into it themselves.",
    "never push `dev` yourself.",
    "Never push `dev`, `staging` or `main`.",
    "no agent merges into `dev` or pushes it.",
  ];
  const retired = (text) => RETIRED.some(([pattern]) => pattern.test(text));
  for (const text of affirmative) assert.ok(retired(text), text);
  for (const text of negated) assert.equal(retired(text), false, text);
});

test("every full policy file states the complete landing and promotion policy", () => {
  const required = [
    [LANDS_BY_PR, "work lands by PR into dev"],
    [
      AGENTS_MERGE_WHEN_GREEN,
      "agents merge into dev once CI is green and the review is clean",
    ],
    [
      AUTOMATIC_PROMOTION,
      "staging promotion is automatic through promote-staging.yml",
    ],
    [
      PROMOTES_BY_AUTO_MERGE,
      "staging promotion mentions auto-merge (the owner merges; agents do not arm it)",
    ],
    [LIMITS_PRODUCTION, "main and production need explicit authorization"],
  ];
  for (const file of FULL_POLICY_FILES) {
    const text = read(file);
    for (const [pattern, meaning] of required) {
      assert.match(text, pattern, `${file}: ${meaning}`);
    }
    assert.doesNotMatch(
      text,
      STANDING_AUTHORIZATION,
      `${file}: staging promotion no longer has standing authorization`
    );
  }
});

test("the ruleset snapshot exists and is wired into CI and pnpm", () => {
  assert.ok(existsSync(join(repoRoot, "infra/github/rulesets.json")));
  const workflow = read(".github/workflows/rulesets-drift.yml");
  assert.match(workflow, DRIFT_WORKFLOW_RUNS_CHECK);
  assert.match(workflow, DRIFT_WORKFLOW_BRANCHES);
  const scripts = JSON.parse(read("package.json")).scripts;
  assert.equal(
    scripts["guardrails:rulesets"],
    "node scripts/guardrails/github-rulesets.mjs --check"
  );
  assert.equal(
    scripts["agents:handoff"],
    "node scripts/agents/review-handoff.mjs"
  );
  assert.match(read("docs/agents/workflow.md"), SNAPSHOT_MENTION);
});
