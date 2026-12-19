// Load-bearing facts in agent instructions must stay true. Agents follow these
// files closely, so a stale name sends them after a skill, script or file that
// no longer exists. Caught so far: a removed skill still named as a fallback,
// an app AGENTS.md saying it had no e2e tests after they were added, an app
// AGENTS.md naming a `pnpm dev:web:<app>` script that was never added, and two
// apps missing from the app tables people and agents read first.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (relativePath) =>
  readFileSync(join(repoRoot, relativePath), "utf8");

const SKILL_MENTION = /`\/([a-z][a-z0-9-]+)`/gu;
const SKILL_CONTEXT = /\b(skill|skills|command|playbook|run|invoke)\b/iu;
// Built-in Claude Code and Codex commands (`/code-review`, Codex `/review`), `/tmp`, and an upstream fallback that the root
// AGENTS.md makes unnecessary (it already supplies the tracker and labels).
const KNOWN_EXTERNAL = new Set([
  "code-review",
  "compact",
  "context",
  "review",
  "schedule",
  "tmp",
  "setup-matt-pocock-skills",
]);
const PNPM_SCRIPT = /`pnpm ([a-z][\w:-]*)/gu;
const ROOT_PATH =
  /`((?:apps|packages|docs|scripts|\.claude|\.codex|\.github)\/[^`\s<>*{}]+)`/gu;
const URL_FRAGMENT = /#.*$/u;
const TRAILING_PUNCTUATION = /[.,;:]$/u;
const NO_E2E_CLAIM = /no e2e|e2e exists only/iu;
const DEV_SCRIPT = /`pnpm (dev:(?:web|pwa):[a-z][a-z0-9-]*)/gu;
const PNPM_BUILTINS = new Set([
  "add",
  "dlx",
  "exec",
  "install",
  "run",
  "test",
  "turbo",
  "vitest",
]);

function trackedFiles(...patterns) {
  const result = spawnSync("git", ["ls-files", ...patterns], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  return result.stdout.trim().split("\n").filter(Boolean);
}

/** The root map and the agent docs that every agent is pointed at. */
const agentDocs = () => ["AGENTS.md", ...trackedFiles("docs/agents/*.md")];

/** Skills an agent can actually invoke by `/name`. */
function invocableNames() {
  return new Set(
    readdirSync(join(repoRoot, ".claude/skills"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  );
}

test("every /skill named in agent docs and skills exists", () => {
  const names = invocableNames();
  const files = [...agentDocs(), ...trackedFiles(".claude/skills/*/SKILL.md")];
  const missing = [];
  for (const file of files) {
    for (const line of read(file).split("\n")) {
      // Only lines that talk about skills or commands; routes such as `/hr`
      // and paths such as `/tmp` are not invocations.
      if (!SKILL_CONTEXT.test(line)) continue;
      for (const match of line.matchAll(SKILL_MENTION)) {
        const name = match[1];
        if (names.has(name) || KNOWN_EXTERNAL.has(name)) continue;
        missing.push(`${file}: /${name}`);
      }
    }
  }
  assert.deepEqual(missing, [], "agent docs name skills that do not exist");
});

test("every `pnpm <script>` in agent docs is a root package script", () => {
  const scripts = new Set(
    Object.keys(JSON.parse(read("package.json")).scripts ?? {})
  );
  const missing = [];
  for (const file of agentDocs()) {
    for (const match of read(file).matchAll(PNPM_SCRIPT)) {
      const name = match[1];
      if (scripts.has(name) || PNPM_BUILTINS.has(name)) continue;
      if (name.startsWith("dev:web:") && scripts.has("dev:web:gms")) continue;
      missing.push(`${file}: pnpm ${name}`);
    }
  }
  assert.deepEqual(
    missing,
    [],
    "agent docs name pnpm scripts that do not exist"
  );
});

test("repo-root paths in agent docs exist", () => {
  const missing = [];
  for (const file of agentDocs()) {
    for (const match of read(file).matchAll(ROOT_PATH)) {
      const path = match[1]
        .replace(URL_FRAGMENT, "")
        .replace(TRAILING_PUNCTUATION, "");
      if (!existsSync(join(repoRoot, path))) missing.push(`${file}: ${path}`);
    }
  }
  assert.deepEqual(missing, [], "agent docs point at paths that do not exist");
});

test("app AGENTS.md files agree with their Playwright setup", () => {
  const problems = [];
  for (const app of readdirSync(join(repoRoot, "apps/web"))) {
    const agents = `apps/web/${app}/AGENTS.md`;
    if (!existsSync(join(repoRoot, agents))) continue;
    const text = read(agents);
    const hasE2e = existsSync(join(repoRoot, `apps/web/${app}/e2e`));
    if (hasE2e && NO_E2E_CLAIM.test(text))
      problems.push(`${agents} says there are no e2e tests, but e2e/ exists`);
    if (hasE2e && !text.includes("e2e"))
      problems.push(`${agents} does not mention its e2e/ smoke tests`);
  }
  assert.deepEqual(problems, []);
});

test("every `pnpm dev:web:<app>` an instruction file or the README names exists", () => {
  const scripts = new Set(
    Object.keys(JSON.parse(read("package.json")).scripts ?? {})
  );
  const missing = [];
  for (const file of trackedFiles("*AGENTS.md", "README.md")) {
    for (const match of read(file).matchAll(DEV_SCRIPT)) {
      if (!scripts.has(match[1])) missing.push(`${file}: pnpm ${match[1]}`);
    }
  }
  assert.deepEqual(
    missing,
    [],
    "these files name a dev script the root package.json does not have; name the `pnpm --filter <package> dev` form instead"
  );
});

test("the app tables list every app under apps/web and apps/pwa", () => {
  const directories = (path) =>
    readdirSync(join(repoRoot, path), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  const readme = read("README.md");
  const overview = read("docs/technical-overview.md");
  const missing = [];
  for (const app of directories("apps/web")) {
    if (!readme.includes(`── ${app}/`))
      missing.push(`README.md layout tree: apps/web/${app}`);
    if (!overview.includes(`| \`${app}\` |`))
      missing.push(`docs/technical-overview.md app table: ${app}`);
  }
  for (const app of directories("apps/pwa")) {
    if (!readme.includes(`── ${app}/`))
      missing.push(`README.md layout tree: apps/pwa/${app}`);
  }
  assert.deepEqual(missing, [], "an app is missing from an app table");
});
