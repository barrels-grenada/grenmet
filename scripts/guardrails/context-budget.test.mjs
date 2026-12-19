// Size budget for what every agent session loads before it starts work (#2765):
// the root AGENTS.md plus every skill description. Both clients load these on
// every session, so growth costs every task. Over budget: move the detail into
// the nested AGENTS.md, skill or docs/agents page that the job already reads and
// leave a one-line pointer. Do not raise the budget to fit new text.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DESCRIPTION_LINE = /^description:\s*(.*)$/mu;

// Measured 6 Dec 2026 after slice 1: AGENTS.md 9,930 bytes + descriptions
// 6,751 bytes = 16,681 bytes. The budget is about 10% above.
export const BUDGET_BYTES = 18_350;
export const ROOT_AGENTS_MAX_BYTES = 10_900;

const bytes = (text) => Buffer.byteLength(text, "utf8");

function descriptionBytes() {
  const skillsRoot = join(repoRoot, ".claude", "skills");
  let total = 0;
  for (const entry of readdirSync(skillsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const text = readFileSync(join(skillsRoot, entry.name, "SKILL.md"), "utf8");
    const match = DESCRIPTION_LINE.exec(text);
    assert.ok(match, `${entry.name}: SKILL.md has no description`);
    total += bytes(match[1]);
  }
  return total;
}

test("root AGENTS.md stays a map", () => {
  const size = bytes(readFileSync(join(repoRoot, "AGENTS.md"), "utf8"));
  assert.ok(
    size <= ROOT_AGENTS_MAX_BYTES,
    `AGENTS.md is ${size} bytes, over ${ROOT_AGENTS_MAX_BYTES}: move job-specific detail to a nested AGENTS.md, skill or docs/agents page`
  );
});

test("root AGENTS.md plus skill descriptions fit the always-loaded budget", () => {
  const agents = bytes(readFileSync(join(repoRoot, "AGENTS.md"), "utf8"));
  const descriptions = descriptionBytes();
  assert.ok(
    agents + descriptions <= BUDGET_BYTES,
    `AGENTS.md (${agents}) + skill descriptions (${descriptions}) = ${agents + descriptions} bytes, over the ${BUDGET_BYTES}-byte budget`
  );
});

// Rules Codex and Claude must load from the root map on every session; the byte
// budget must never be met by moving them out (review of #2777).
const MUST_STAY_IN_ROOT = [
  [/require_permission/u, "org/admin routes use require_permission"],
  [/src\/auth\/permissions\.py/u, "permission keys are registered"],
  [/ADR-0025/u, "route zones"],
  [/@barrelsgd\/api-client/u, "API types only from the generated client"],
  [/never hand-write/iu, "no hand-written API types"],
  [/personal data in Sentry/u, "no personal data in Sentry"],
  [/@sentry\/nextjs/u, "no @sentry/nextjs in shared packages"],
  [/teach one concept at a time/u, "teaching style"],
  [/security-reviewer/u, "risk:high and agent-rules security review"],
  [
    /Enforcement files[\s\S]{0,200}?owner-merge/u,
    "enforcement files are owner-merge",
  ],
  [/Security review: no open findings/u, "agent-rules merge line"],
  [/promote-staging\.yml/u, "staging promotion is automatic"],
];

test("rules every session must load stay in the root AGENTS.md", () => {
  const text = readFileSync(join(repoRoot, "AGENTS.md"), "utf8");
  for (const [pattern, meaning] of MUST_STAY_IN_ROOT) {
    assert.match(text, pattern, `AGENTS.md lost a rule: ${meaning}`);
  }
});

// Nested AGENTS.md files load whenever an agent works in their folder, so a long
// one costs every task there. Keep invariants and a "read before you change"
// table in AGENTS.md; move how-it-works detail to docs/api/<domain>-reference.md
// or the app's docs page (example: src/eregister, 36,057 -> 4,210 bytes).
export const NESTED_AGENTS_MAX_BYTES = 12_000;

// Files over the limit on 19 Dec 2026, capped at that size: they may shrink,
// never grow. Delete an entry once its file is under the limit; never raise one.
const NESTED_AGENTS_CEILINGS = new Map([
  ["apps/api/fastapi/src/bookings/AGENTS.md", 37_038],
  ["apps/api/fastapi/src/hr/AGENTS.md", 29_540],
  ["apps/web/gaa-admin/AGENTS.md", 29_090],
  ["apps/web/bookings/AGENTS.md", 28_470],
  ["apps/api/fastapi/src/organisations/AGENTS.md", 26_265],
  ["apps/api/fastapi/src/cap/AGENTS.md", 25_459],
  ["apps/web/gms/AGENTS.md", 25_180],
  ["apps/web/account/AGENTS.md", 24_759],
  ["apps/api/fastapi/src/auth/AGENTS.md", 24_502],
  ["apps/web/hr/AGENTS.md", 21_770],
  ["apps/web/events/AGENTS.md", 18_170],
  ["apps/api/fastapi/src/billing/AGENTS.md", 17_251],
  ["apps/api/fastapi/src/worker/AGENTS.md", 15_860],
  ["apps/web/auth/AGENTS.md", 15_138],
  ["apps/api/fastapi/src/subscriptions/AGENTS.md", 14_581],
  ["apps/api/fastapi/src/rewards/AGENTS.md", 14_709],
  ["apps/web/cms/AGENTS.md", 13_705],
  ["apps/web/admin/AGENTS.md", 13_129],
  ["apps/api/fastapi/src/events/AGENTS.md", 12_252],
  ["apps/api/fastapi/src/janitorial/AGENTS.md", 12_238],
]);

function nestedAgentsFiles() {
  const found = [];
  const skip = new Set([
    "node_modules",
    ".git",
    ".next",
    ".turbo",
    "dist",
    ".venv",
    ".claude",
  ]);
  const walk = (relative) => {
    for (const entry of readdirSync(join(repoRoot, relative), {
      withFileTypes: true,
    })) {
      if (skip.has(entry.name)) continue;
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path);
      else if (entry.name === "AGENTS.md" && relative) found.push(path);
    }
  };
  for (const top of ["apps", "packages", "tests"]) walk(top);
  return found;
}

test("nested AGENTS.md files stay within their budget", () => {
  for (const path of nestedAgentsFiles()) {
    const size = bytes(readFileSync(join(repoRoot, path), "utf8"));
    const limit = NESTED_AGENTS_CEILINGS.get(path) ?? NESTED_AGENTS_MAX_BYTES;
    assert.ok(
      size <= limit,
      `${path} is ${size} bytes, over ${limit}: keep invariants in AGENTS.md and move how-it-works detail to docs/api/<domain>-reference.md (see src/eregister)`
    );
  }
});

test("nested AGENTS.md ceilings are removed once a file fits", () => {
  for (const [path, ceiling] of NESTED_AGENTS_CEILINGS) {
    assert.ok(
      ceiling > NESTED_AGENTS_MAX_BYTES,
      `${path}: ceiling ${ceiling} is not above the limit`
    );
    const size = bytes(readFileSync(join(repoRoot, path), "utf8"));
    assert.ok(
      size > NESTED_AGENTS_MAX_BYTES,
      `${path} is ${size} bytes, within ${NESTED_AGENTS_MAX_BYTES}: delete its entry from NESTED_AGENTS_CEILINGS`
    );
  }
});
