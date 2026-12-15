import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

// ADR-0084: with require_code_owner_review on the dev ruleset, GitHub blocks an
// agent merge only for paths CODEOWNERS names. So every path the hook treats as
// owner-merge must be owned, and nothing the hook lets agents merge may be.
const HOOK = fileURLToPath(
  new URL("../../.claude/hooks/block-dangerous-git.mjs", import.meta.url)
);
const CODEOWNERS = fileURLToPath(
  new URL("../../.github/CODEOWNERS", import.meta.url)
);
const OWNER_LIST = /const OWNER_ONLY_PATHS = \[\n([\s\S]*?)\n\];/u;
const PATTERN_LINE = /^\s*\/(.+)\/([a-z]*),$/u;
const SPECIALS = /[.+^${}()|[\]\\]/gu;
const OWNER = "@Marcus100";
const LEADING_SLASH = /^\//u;
const TRAILING_SLASH = /\/$/u;
const WHITESPACE = /\s+/u;

function hookPatterns() {
  const block = OWNER_LIST.exec(readFileSync(HOOK, "utf8"))?.[1];
  assert.ok(block, "the hook still declares OWNER_ONLY_PATHS");
  return block
    .split("\n")
    .map((entry) => PATTERN_LINE.exec(entry))
    .filter(Boolean)
    .map(([, pattern, flags]) => new RegExp(pattern, flags));
}

// A small gitignore-style matcher: anchored when it has a leading or inner
// slash, `*` within a segment, `**` across segments, a trailing slash for a
// directory.
function toRegExp(pattern) {
  const directory = pattern.endsWith("/");
  const anchored = pattern.slice(0, -1).includes("/");
  const body = pattern
    .replace(LEADING_SLASH, "")
    .replace(TRAILING_SLASH, "")
    .replace(SPECIALS, "\\$&")
    .replaceAll("**/", "\u0000")
    .replaceAll("*", "[^/]*")
    .replaceAll("\u0000", "(?:.*/)?");
  const start = anchored ? "^" : "(?:^|/)";
  return new RegExp(`${start}${body}${directory ? "/.*" : "(?:/.*)?"}$`, "u");
}

function rules() {
  return readFileSync(CODEOWNERS, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => {
      const [pattern, ...owners] = line.split(WHITESPACE);
      return { owners, regexp: toRegExp(pattern) };
    });
}

function ownersOf(file) {
  let owners = [];
  for (const rule of rules()) {
    if (rule.regexp.test(file)) {
      owners = rule.owners;
    }
  }
  return owners;
}

// One sample per hook pattern; a new pattern with no sample fails below.
const OWNED = [
  ".claude/hooks/block-dangerous-git.mjs",
  ".claude/settings.json",
  ".claude/settings.local.json",
  ".codex/config.toml",
  ".agents/rules/settings.json",
  "scripts/agents/app-token.mjs",
  "scripts/ci/promotion-checks.mjs",
  "scripts/production/deploy.sh",
  "scripts/ops/promote-staging.mjs",
  "scripts/monitoring/probe.mjs",
  "infra/backups/run.sh",
  ".devcontainer/devcontainer.json",
  ".vscode/settings.json",
  ".zed/settings.json",
  ".mcp.json",
  ".gitleaks.toml",
  "skills-lock.json",
  "pnpm-workspace.yaml",
  ".npmrc",
  "pnpm-lock.yaml",
  ".github/workflows/ci-api.yml",
  ".github/CODEOWNERS",
  "infra/github/rulesets.json",
  "CODEOWNERS",
  ".husky/pre-commit",
  "package.json",
  "scripts/guardrails/check-agent-config.mjs",
  "scripts/verification/run.sh",
];
// Agents may merge these after a review, so GitHub must not block them.
const NOT_OWNED = [
  "scripts/guardrails/check-agent-config.test.mjs",
  "scripts/verification/e2e-api.sh",
  "apps/web/gms/package.json",
  "docs/agents/workflow.md",
];

test("every hook owner-only pattern has an owned sample", () => {
  const patterns = hookPatterns();
  assert.ok(patterns.length >= 20, "the hook list was read");
  for (const pattern of patterns) {
    assert.ok(
      OWNED.some((file) => pattern.test(file)),
      `no sample for ${pattern}`
    );
  }
});

test("CODEOWNERS names the owner on every owner-merge path", () => {
  const patterns = hookPatterns();
  for (const file of OWNED) {
    assert.ok(
      patterns.some((pattern) => pattern.test(file)),
      `${file} is not owner-merge in the hook`
    );
    assert.deepEqual(ownersOf(file), [OWNER], `${file} lacks a code owner`);
  }
});

test("CODEOWNERS leaves agent-mergeable paths unowned", () => {
  const patterns = hookPatterns();
  for (const file of NOT_OWNED) {
    assert.equal(
      patterns.some((pattern) => pattern.test(file)),
      false,
      `${file} is owner-merge in the hook`
    );
    assert.deepEqual(ownersOf(file), [], `${file} would block an agent merge`);
  }
});
