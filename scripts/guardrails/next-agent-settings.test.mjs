// Next.js must not write to our agent instruction files. Out of the box it
// rewrites a managed block in each app's AGENTS.md on every `next dev` start and
// can ask coding agents to upgrade. AGENTS.md changes only through review, and
// dependency upgrades arrive as pull requests, so every app turns both off and
// keeps its own pointer to the docs shipped inside the installed package.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CONFIG_NAME = /^next\.config\.(?:ts|mts|js|mjs|cjs)$/u;
const SKIPPED_DIRS = new Set([
  ".next",
  ".turbo",
  "dist",
  "node_modules",
  "out",
]);
const VENDORED = /^(?:surface|wis2box)\//u;
const GENERATED = /\/gen\//u;
const MANAGED_MARKER = /nextjs-agent-|NEXT-AGENTS-MD-/u;
const DOCS_POINTER = "node_modules/next/dist/docs/";
const MIN_APPS = 10;
const AGENT_RULES_OFF = /\bagentRules:\s*false\b/u;
const AGENT_UPGRADE_OFF = /\bagentUpgrade:\s*false\b/u;
const AGENT_FEEDBACK_ON = /\bagentFeedback:\s*true\b/u;

const stripComments = (source) =>
  source
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replace(/(^|[^:"'`])\/\/.*$/gmu, "$1");

function listDirs(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !SKIPPED_DIRS.has(entry.name))
    .map((entry) => join(dir, entry.name));
}

// Every app under apps/<group>/<app> that has a Next config.
function nextApps() {
  const apps = [];
  for (const group of listDirs(join(repoRoot, "apps"))) {
    for (const dir of listDirs(group)) {
      const config = readdirSync(dir).find((name) => CONFIG_NAME.test(name));
      if (config) apps.push({ config: join(dir, config), dir });
    }
  }
  return apps;
}

const rel = (path) => path.slice(repoRoot.length + 1);

const apps = nextApps();

test("the list of Next apps is not suspiciously short", () => {
  assert.ok(
    apps.length >= MIN_APPS,
    `found only ${apps.length} Next apps under apps/*/*: fix the discovery path in scripts/guardrails/next-agent-settings.test.mjs so this test cannot pass on nothing`
  );
});

test("every app config turns off the Next.js agent file writes", () => {
  for (const { config } of apps) {
    const source = stripComments(readFileSync(config, "utf8"));
    assert.match(
      source,
      AGENT_RULES_OFF,
      `${rel(config)}: add \`agentRules: false\` at the top level of the config so Next.js never writes to AGENTS.md`
    );
    assert.match(
      source,
      AGENT_UPGRADE_OFF,
      `${rel(config)}: add \`agentUpgrade: false\` inside \`experimental\` so Next.js never asks agents to upgrade`
    );
    assert.doesNotMatch(
      source,
      AGENT_FEEDBACK_ON,
      `${rel(config)}: remove \`agentFeedback: true\`, it makes Next.js write to AGENTS.md`
    );
  }
});

test("no AGENTS.md holds a block managed by Next.js", () => {
  const tracked = execFileSync("git", ["ls-files", "*AGENTS.md"], {
    cwd: repoRoot,
    encoding: "utf8",
  })
    .split("\n")
    .filter(
      (file) =>
        file &&
        existsSync(join(repoRoot, file)) &&
        !VENDORED.test(file) &&
        !GENERATED.test(file)
    );
  assert.ok(tracked.length > 0, "git listed no AGENTS.md files");
  for (const file of tracked) {
    assert.doesNotMatch(
      readFileSync(join(repoRoot, file), "utf8"),
      MANAGED_MARKER,
      `${file}: delete the block Next.js wrote (markers included) and keep the Next.js docs paragraph in our own words`
    );
  }
});

test("every Next app's AGENTS.md points at the docs shipped with Next.js", () => {
  for (const { dir } of apps) {
    const file = join(dir, "AGENTS.md");
    assert.ok(
      existsSync(file),
      `${rel(dir)}: add an AGENTS.md that points at \`${DOCS_POINTER}\``
    );
    assert.ok(
      readFileSync(file, "utf8").includes(DOCS_POINTER),
      `${rel(file)}: add the "Next.js docs" paragraph that points at \`${DOCS_POINTER}\``
    );
  }
});
