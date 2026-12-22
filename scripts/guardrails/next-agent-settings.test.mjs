// Next.js must not write to our agent instruction files. Out of the box it
// rewrites a managed block in each app's AGENTS.md on every `next dev` start and
// can ask coding agents to upgrade. AGENTS.md changes only through review, and
// dependency upgrades arrive as pull requests, so every app turns both off and
// keeps its own pointer to the docs shipped inside the installed package.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CONFIG_NAME = /(?:^|\/)next\.config\.(?:ts|mts|js|mjs|cjs)$/u;
const VENDORED = /^(?:surface|wis2box)\//u;
const GENERATED = /\/gen\//u;
const MANAGED_MARKER = /(?:BEGIN|END):next|NEXT-AGENTS-MD-/iu;
const DOCS_POINTER = "node_modules/next/dist/docs/";
const MIN_APPS = 10;
const KEY_VALUE = (key) => new RegExp(`\\b${key}\\s*:\\s*([^,}\\n]*)`, "gu");

const stripComments = (source) =>
  source
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replace(/(^|[^:"'`])\/\/.*$/gmu, "$1");

function values(source, key) {
  return [...source.matchAll(KEY_VALUE(key))].map((m) => m[1].trim());
}

// Problems with one Next config source; empty when the settings are right.
export function configProblems(rawSource) {
  const source = stripComments(rawSource);
  const problems = [];
  for (const [key, where] of [
    ["agentRules", "at the top level of the config"],
    ["agentUpgrade", "inside `experimental`"],
  ]) {
    const found = values(source, key);
    if (found.length !== 1 || found[0] !== "false")
      problems.push(
        `set \`${key}: false\` exactly once ${where} so Next.js never writes to AGENTS.md or asks agents to upgrade`
      );
  }
  if (values(source, "agentFeedback").some((value) => value !== "false"))
    problems.push(
      "remove `agentFeedback` or set it to `false`, because enabling it makes Next.js write to AGENTS.md"
    );
  return problems;
}

const isRepoFile = (file) =>
  file &&
  existsSync(join(repoRoot, file)) &&
  !VENDORED.test(file) &&
  !GENERATED.test(file);

const tracked = (pattern) =>
  execFileSync("git", ["ls-files", pattern], {
    cwd: repoRoot,
    encoding: "utf8",
  })
    .split("\n")
    .filter(isRepoFile);

const configs = tracked("*next.config.*").filter((file) =>
  CONFIG_NAME.test(file)
);
const apps = configs.map((config) => dirname(config));

test("the list of Next apps is not suspiciously short", () => {
  assert.ok(
    configs.length >= MIN_APPS,
    `found only ${configs.length} tracked Next configs: fix the discovery in scripts/guardrails/next-agent-settings.test.mjs so this test cannot pass on nothing`
  );
});

test("configProblems can fail for each rule", () => {
  const good = "{ agentRules: false, experimental: { agentUpgrade: false } }";
  assert.deepEqual(configProblems(good), []);
  assert.deepEqual(
    configProblems(`${good.slice(0, -1)}, agentFeedback: false }`),
    []
  );
  const bad = [
    "{ agentRules: true, experimental: { agentUpgrade: false } }",
    '{ agentRules: false, experimental: { agentUpgrade: "security" } }',
    "{ agentRules: false, agentRules: false, experimental: { agentUpgrade: false } }",
    "{ agentRules: false, experimental: { agentUpgrade: false, agentUpgrade: false } }",
    "{ // agentRules: false\n experimental: { agentUpgrade: false } }",
    "{ agentRules: false, experimental: { /* agentUpgrade: false */ } }",
    "{ agentRules: false, experimental: { agentUpgrade: false, agentFeedback: true } }",
    "{ agentRules: false, experimental: { agentUpgrade: false, agentFeedback: someFlag } }",
  ];
  for (const source of bad)
    assert.ok(configProblems(source).length > 0, source);
});

test("every Next config turns off the Next.js agent file writes", () => {
  for (const config of configs) {
    const problems = configProblems(
      readFileSync(join(repoRoot, config), "utf8")
    );
    assert.deepEqual(problems, [], `${config}: ${problems.join("; ")}`);
  }
});

test("no AGENTS.md holds a block managed by Next.js", () => {
  const files = tracked("*AGENTS.md");
  assert.ok(files.length > 0, "git listed no AGENTS.md files");
  for (const file of files) {
    assert.doesNotMatch(
      readFileSync(join(repoRoot, file), "utf8"),
      MANAGED_MARKER,
      `${file}: delete the block Next.js wrote (markers included) and keep the Next.js docs paragraph in our own words`
    );
  }
});

test("every Next app's AGENTS.md points at the docs shipped with Next.js", () => {
  for (const dir of apps) {
    const file = join(repoRoot, dir, "AGENTS.md");
    assert.ok(
      existsSync(file),
      `${dir}: add an AGENTS.md that points at \`${DOCS_POINTER}\``
    );
    assert.ok(
      readFileSync(file, "utf8").includes(DOCS_POINTER),
      `${dir}/AGENTS.md: add the "Next.js docs" paragraph that points at \`${DOCS_POINTER}\``
    );
  }
});
