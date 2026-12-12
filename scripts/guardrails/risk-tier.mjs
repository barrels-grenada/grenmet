#!/usr/bin/env node
// Classifies a change as low, standard or high risk from its paths, so
// unattended agent PRs can be routed: high always needs a human reviewer.
// Usage: node scripts/guardrails/risk-tier.mjs --staged | --base <ref> [--head <ref>]
//        | --pr-files <json> [--expected <count>]
// --pr-files reads `gh api --paginate --slurp repos/<repo>/pulls/<n>/files`
// output (the Labeler workflow, which never checks out or runs the PR's
// code). --expected is the PR's changed_files: a shorter list is high.

import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Every API domain package is classed in apps/api/fastapi/module-tiers.json
// (sorted, one tier per module), and a test fails when a new package is in
// neither tier, so nobody adds a domain that silently skips the high-risk
// reviews. The file is not an owner path, so an agent can add a module at
// "high" and merge it. This script (an owner path) enforces the rule that
// the list never loosens: against a base, lowering a tier or adding one below the highest tier fails (--base), so only the
// owner can merge that. A package missing from the file is high.
// High: moves money, grants access, holds personal or staff records, sends
// to outside endpoints, publishes official products or warnings, holds a
// machine secret, or provides shared crypto and signing helpers (utils).
// Standard: read-only reference data with no personal data, secrets,
// publishing or access grants. transport moves to high when drivers, rider
// registration or live location land (its roadmap).
export const MODULE_TIERS_PATH = "apps/api/fastapi/module-tiers.json";
const TIER_RANK = { high: 2, standard: 1 };
const HIGHEST_TIER = "high";

export function parseModuleTiers(text) {
  const tiers = JSON.parse(text);
  if (!tiers || typeof tiers !== "object" || Array.isArray(tiers))
    throw new Error(`${MODULE_TIERS_PATH} must be a JSON object`);
  for (const [name, tier] of Object.entries(tiers))
    if (!Object.hasOwn(TIER_RANK, tier))
      throw new Error(`${MODULE_TIERS_PATH}: ${name} has unknown tier ${tier}`);
  return tiers;
}

/**
 * The module tier list, or an empty list when the file is absent (a sparse
 * checkout that lacks it). An empty list makes every API module risk:high, so
 * a missing file can only raise a tier, never lower it. Any other read or
 * parse error still throws.
 */
export function loadModuleTiers(
  read = () =>
    readFileSync(new URL(`../../${MODULE_TIERS_PATH}`, import.meta.url), "utf8")
) {
  try {
    return parseModuleTiers(read());
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    console.error(
      `risk-tier: ${MODULE_TIERS_PATH} is missing; every API module counts as risk:high`
    );
    return {};
  }
}

const MODULE_TIERS = loadModuleTiers();
const modulesAt = (wanted) =>
  Object.entries(MODULE_TIERS)
    .filter(([, tier]) => tier === wanted)
    .map(([name]) => name);
export const HIGH_API_DOMAINS = modulesAt("high");
export const STANDARD_API_DOMAINS = modulesAt("standard");

/**
 * What a change to the module tier list does that only the owner may do:
 * put a module below the tier it has in EVERY reference list (the dev tip,
 * and the PR's own base when that differs), or add one below the highest
 * tier. A module missing from a list counts as high there, so a removal
 * loosens nothing, a tier raised on dev after a release was cut is not a
 * lowering, and a new module below high is lower than all references.
 * Takes the head list and one or more reference lists; one message each.
 */
export function tierListViolations(head, ...references) {
  const violations = [];
  for (const [name, tier] of Object.entries(head)) {
    const ranks = references.map((list) =>
      Object.hasOwn(list, name)
        ? TIER_RANK[list[name]]
        : TIER_RANK[HIGHEST_TIER]
    );
    if (TIER_RANK[tier] >= Math.min(...ranks)) continue;
    violations.push(
      references.some((list) => Object.hasOwn(list, name))
        ? `module ${name} was lowered to ${tier}`
        : `module ${name} was added at ${tier}, below the highest tier (${HIGHEST_TIER})`
    );
  }
  return violations;
}

/** Escapes regex metacharacters so a module name is matched literally. */
export const escapeRegExp = (text) =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);

/** Files in an API module that is not in the given standard list. */
export function unlistedApiModulePattern(standardModules) {
  return new RegExp(
    `^apps/api/fastapi/src/(?!(?:${standardModules.map(escapeRegExp).join("|")})/)[^/_][^/]*/`,
    "u"
  );
}

// Security, data, delivery, enforcement and dependency surfaces. Order is
// irrelevant. Keep in step with the enforcement group in
// docs/agents/workflow.md (Merging into dev).
const HIGH = [
  [/^apps\/api\/fastapi\/src\/auth\//u, "API auth"],
  // API modules are high unless module-tiers.json lists them standard, so a
  // package missing from the list defaults to high (docs/security.md, the
  // security-reviewer brief). Directories starting with "_" are not modules.
  [
    unlistedApiModulePattern(STANDARD_API_DOMAINS),
    "money, access, personal-data or delivery domain (or an unlisted module)",
  ],
  [
    new RegExp(`^${MODULE_TIERS_PATH.replaceAll(".", "\\.")}$`, "u"),
    "module tier list",
  ],
  // App-wide API modules: request pipeline, settings, errors, database,
  // outbox and email, and the security helpers.
  [
    /^apps\/api\/fastapi\/src\/(?:main|config|request_context|exceptions|database|outbox|email|dependencies|turnstile|rate_limit|idempotency)\.py$/u,
    "API core or security module",
  ],
  // Web request gates: every app's proxy or middleware and auth routes, and
  // the CAP feed proxy.
  [
    /^apps\/web\/[^/]+\/src\/(?:proxy\.ts|middleware\.ts|app\/auth\/)|^apps\/web\/cap\/src\/lib\/feed-proxy\.ts$/u,
    "web request gate",
  ],
  [/(?:^|\/)permissions\.py$/u, "permission catalogue"],
  [/^apps\/api\/fastapi\/alembic\/versions\//u, "main DB migration"],
  [/^apps\/api\/fastapi\/src\/[^/]+\/migrations\//u, "domain DB migration"],
  [/^packages\/auth\//u, "shared auth package"],
  [/^apps\/web\/auth\//u, "auth app"],
  [/^\.github\//u, "CI/CD workflow"],
  [/^infra\//u, "infrastructure"],
  [
    /(?:^|\/)Dockerfile[^/]*$|(?:^|\/)docker-compose[^/]*\.ya?ml$/u,
    "container build",
  ],
  [/^\.claude\/(?:hooks|settings[^/]*\.json)|^\.codex\//u, "agent guardrail"],
  // Agent-rules files merge once the body carries the Security review
  // line (AGENTS.md): every AGENTS.md, .claude, .agents, docs/agents; guardrail
  // tests are covered by the scripts rule below.
  [
    /(?:^|\/)AGENTS\.md$|^\.(?:claude|agents)\/|^docs\/agents\//u,
    "agent rules",
  ],
  [
    /^(?:\.husky|\.devcontainer)\/|^(?:\.gitleaks\.toml|\.npmrc|\.mcp\.json|skills-lock\.json)$|(?:^|\/)CODEOWNERS$/u,
    "enforcement file",
  ],
  [
    /^scripts\/(?:agents|ci|guardrails|monitoring|ops|production|verification)\//u,
    "enforcement or delivery script",
  ],
  [
    /(?:^|\/)(?:package\.json|pyproject\.toml)$|^(?:pnpm-lock\.yaml|pnpm-workspace\.yaml|uv\.lock)$/u,
    "dependencies",
  ],
  [/^(?:turbo\.json|biome\.jsonc|tsconfig[^/]*\.json)$/u, "repo toolchain"],
];

// Changes that cannot alter runtime behaviour on their own. Agent rules
// (skills, briefs, docs/agents) are high above, never low.
const LOW = [
  /\.mdx?$/u,
  /^docs\//u,
  /(?:^|\/)(?:tests?|__tests__)\//u,
  /\.(?:test|spec)\.[cm]?[jt]sx?$/u,
  /(?:^|\/)test_[^/]+\.py$/u,
];

export function riskTier(files) {
  const reasons = [];
  for (const file of files)
    for (const [pattern, reason] of HIGH)
      if (pattern.test(file)) reasons.push(`${reason}: ${file}`);
  if (reasons.length > 0) return { reasons, tier: "high" };
  if (files.length > 0 && files.every((f) => LOW.some((p) => p.test(f))))
    return { reasons: ["docs and tests only"], tier: "low" };
  return { reasons: [], tier: "standard" };
}

const hasControlCharacter = (name) =>
  [...name].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);

/** Names and count from the pulls/{n}/files API (pages, or one page). */
export function prFiles(pages) {
  const entries = (Array.isArray(pages) ? pages : [])
    .flatMap((page) => (Array.isArray(page) ? page : [page]))
    .filter((entry) => entry && typeof entry === "object");
  const names = [];
  for (const { filename, previous_filename: previous } of entries)
    for (const name of [filename, previous])
      if (typeof name === "string" && name !== "") names.push(name);
  return { count: entries.length, names: [...new Set(names)] };
}

/**
 * The tier of a PR from its API file list. An incomplete list (the API stops
 * at 3,000 files) or a name with a control character is high, never lower.
 */
export function prRiskTier(pages, expected = 0) {
  const { count, names } = prFiles(pages);
  if (names.some(hasControlCharacter))
    return { reasons: ["a file name has a control character"], tier: "high" };
  if (count < expected)
    return {
      reasons: [`only ${count} of ${expected} changed files were listed`],
      tier: "high",
    };
  return riskTier(names);
}

/** Reasons carry PR-controlled names: escape them so logs stay one line each. */
export function printable(text) {
  return hasControlCharacter(text) ? JSON.stringify(text) : text;
}

/**
 * CI mode: compares two data files (base and head) and never runs git, so a
 * job can read the lists as data with the dev tip's trusted script.
 */
function compareTierFiles(devFile, headFile, baseFile) {
  if (!(devFile && headFile))
    throw new Error(
      "Usage: risk-tier.mjs --compare-tiers <dev.json> <head.json> [<pr-base.json>]"
    );
  const read = (file) => parseModuleTiers(readFileSync(file, "utf8"));
  const violations = tierListViolations(
    read(headFile),
    read(devFile),
    ...(baseFile ? [read(baseFile)] : [])
  );
  return {
    reasons: violations.map((v) => `owner-merge only, ${v}`),
    tier: violations.length > 0 ? "high" : "standard",
    violations,
  };
}

function classify(args) {
  if (args[0] === "--compare-tiers")
    return compareTierFiles(args[1], args[2], args[3]);
  if (args[0] === "--pr-files") {
    const expected = args[2] === "--expected" ? Number(args[3]) : 0;
    if (!(args[1] && Number.isInteger(expected) && expected >= 0))
      throw new Error(
        "Usage: risk-tier.mjs --pr-files <json> [--expected <count>]"
      );
    return prRiskTier(JSON.parse(readFileSync(args[1], "utf8")), expected);
  }
  const range =
    args[0] === "--staged"
      ? ["--cached"]
      : [args[1], args[3] ?? "HEAD"].filter(Boolean);
  if (args[0] !== "--staged" && args[0] !== "--base")
    throw new Error(
      "Usage: risk-tier.mjs --staged | --base <ref> [--head <ref>] | --pr-files <json> [--expected <count>]"
    );
  const result = spawnSync(
    "git",
    ["diff", "--name-only", "--find-renames", ...range],
    { encoding: "utf8" }
  );
  if (result.status !== 0) throw new Error(result.stderr.trim());
  const files = result.stdout.split("\n").filter(Boolean);
  const verdict = riskTier(files);
  if (args[0] !== "--base" || !files.includes(MODULE_TIERS_PATH))
    return verdict;
  // A base without the file is the change that introduces it: nothing to
  // loosen yet.
  const baseText = gitShow(args[1], MODULE_TIERS_PATH, true);
  if (baseText === null) return verdict;
  const violations = tierListViolations(
    parseModuleTiers(gitShow(args[3] ?? "HEAD", MODULE_TIERS_PATH)),
    parseModuleTiers(baseText)
  );
  if (violations.length === 0) return verdict;
  return {
    reasons: [
      ...violations.map((v) => `owner-merge only, ${v}`),
      ...verdict.reasons,
    ],
    tier: "high",
    violations,
  };
}

function gitShow(ref, path, missingOk = false) {
  const shown = spawnSync("git", ["show", `${ref}:${path}`], {
    encoding: "utf8",
  });
  if (shown.status !== 0 && missingOk) return null;
  if (shown.status !== 0) throw new Error(shown.stderr.trim());
  return shown.stdout;
}

/** True when this file is the entry point, also when run through a symlink. */
function invokedDirectly() {
  try {
    return (
      realpathSync(process.argv[1] ?? "") ===
      realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  try {
    const { reasons, tier, violations } = classify(process.argv.slice(2));
    console.log(`risk-tier: ${tier}`);
    for (const reason of reasons.slice(0, 20))
      console.log(`  ${printable(reason)}`);
    if (violations?.length > 0) {
      console.error(
        "The module tier list may only grow at the highest tier; the owner merges this PR."
      );
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 2;
  }
}
