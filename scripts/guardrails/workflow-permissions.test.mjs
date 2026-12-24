// Least-privilege workflow tokens (#3630 decision b). Pinning a required check
// to the GitHub Actions app does not stop forgery: a workflow on any pushed
// branch that can ask for `checks: write` or `statuses: write` can create a
// check or status named like a required one, and the app is "GitHub Actions".
// So no workflow may request either permission and every workflow declares its
// token permissions explicitly. This test and CODEOWNERS act only at merge
// time: a pushed branch runs its own workflow copies, so only the ruleset rule
// below actually stops forgery.
//
// Owner step (cannot be done from a branch): in the "Protect dev" ruleset add
// the rule "Require workflows to pass before merging" (repository rulesets,
// Organization/Team plan) for the CI workflows, so the result comes from the
// workflow file on the base branch, not from a name a branch could claim.
// docs/operations/workflow-permissions.md has the click path.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const ROOT = new URL("../../", import.meta.url);
const WORKFLOWS = new URL(".github/workflows/", ROOT);
const FILES = readdirSync(WORKFLOWS).filter((name) => /\.ya?ml$/u.test(name));

const FORBIDDEN = new Set(["checks", "statuses"]);
const KEY = /^(\s*)["']?([\w-]+)["']?\s*:\s*(\S.*?)?\s*(?:#.*)?$/u;
const BLOCK_START = /^(\s*)["']?permissions["']?\s*:\s*(\S.*?)?\s*(?:#.*)?$/u;
// `permissions` as a key inside a flow map earlier on the same line, e.g.
// `a: { permissions: { statuses: write } }` or `{"permissions": {...}}`.
const FLOW_KEY = /[{,]\s*["']?permissions["']?\s*:\s*(\{[^{}]*\}|[^\s,{}]+)/gu;
// No YAML library is a direct dependency of the repo, so this stays a line
// scanner; the tests at the bottom pin the shapes it must read.
const unquote = (value) => value.replace(/^["']|["']$/gu, "");

// File, job-level scope, and why. Smokeshow posts its coverage link as a commit
// status with context "coverage" (SMOKESHOW_GITHUB_CONTEXT), which is not a
// required context of any ruleset (asserted below). The workflow runs only for
// pushes to main, from a branch-locked environment. Pre-existing risk:
// `statuses: write` can set ANY context, so this exception relies on the job
// staying branch-locked and on the ruleset (layer 3) pinning required checks.
export const ALLOWED_FORBIDDEN = new Map([
  ["smokeshow.yml", new Set(["statuses"])], // job level only: see below
]);

// Top-level (workflow-wide) scopes above read access that exist today. A new
// workflow-wide write is a regression: put it on the job that needs it.
export const TOP_LEVEL_WRITE = new Map([
  ["draft-release.yml", new Set(["contents"])],
  ["promote-staging.yml", new Set(["pull-requests"])],
  ["staging-smoke.yml", new Set(["pull-requests", "issues"])],
]);

/** Every `permissions:` block of a workflow: [{ level, scopes: Map }]. */
export function permissionBlocks(text) {
  const lines = text.split("\n");
  const blocks = [];
  for (let index = 0; index < lines.length; index += 1) {
    for (const flow of lines[index].matchAll(FLOW_KEY)) {
      const scopes = new Map();
      const body = unquote(flow[1]);
      if (body.startsWith("{")) {
        for (const pair of body.replace(/^\{|\}$/gu, "").split(",")) {
          const [key, value = ""] = pair.split(":");
          if (key.trim()) scopes.set(unquote(key.trim()), unquote(value.trim()));
        }
      } else {
        scopes.set("*", body);
      }
      blocks.push({ level: "job", scopes });
    }
    const match = BLOCK_START.exec(lines[index]);
    if (!match) continue;
    const indent = match[1].length;
    const scopes = new Map();
    const inline = match[2] ? unquote(match[2]) : "";
    if (inline.startsWith("{") && inline !== "{}") {
      // Flow style: permissions: { checks: write, contents: read }
      for (const pair of inline.replace(/^\{|\}$/gu, "").split(",")) {
        const [key, value = ""] = pair.split(":");
        if (key.trim()) scopes.set(unquote(key.trim()), unquote(value.trim()));
      }
    } else if (inline) {
      scopes.set("*", inline);
    }
    for (let next = index + 1; next < lines.length; next += 1) {
      const line = lines[next];
      if (!line.trim() || line.trim().startsWith("#")) continue;
      const child = KEY.exec(line);
      if (!child || child[1].length <= indent) break;
      scopes.set(child[2], unquote(child[3] ?? ""));
    }
    blocks.push({ level: indent === 0 ? "workflow" : "job", scopes });
  }
  return blocks;
}

/** App-token inputs such as `permission-checks: write` request a scope too. */
export function appTokenScopes(text) {
  const found = [];
  for (const line of text.split("\n")) {
    const match = /^\s*permission-([\w-]+):\s*(\S+)/u.exec(line);
    if (match) found.push([match[1], match[2]]);
  }
  return found;
}

test("every workflow declares workflow-level permissions explicitly", () => {
  for (const name of FILES) {
    const blocks = permissionBlocks(readFileSync(new URL(name, WORKFLOWS), "utf8"));
    assert.ok(
      blocks.some((block) => block.level === "workflow"),
      `${name} has no top-level permissions: block (the default token may be read-write)`
    );
  }
});

test("no workflow uses write-all or leaves a permissions block empty", () => {
  for (const name of FILES) {
    for (const block of permissionBlocks(
      readFileSync(new URL(name, WORKFLOWS), "utf8")
    )) {
      assert.ok(
        [undefined, "read-all", "{}"].includes(block.scopes.get("*")),
        `${name}: permissions must be a map, read-all or {} (got ${block.scopes.get("*")})`
      );
      assert.ok(
        block.scopes.size > 0,
        `${name}: an empty permissions: block`
      );
    }
  }
});

test("no workflow requests checks: write or statuses: write", () => {
  for (const name of FILES) {
    const text = readFileSync(new URL(name, WORKFLOWS), "utf8");
    const allowed = ALLOWED_FORBIDDEN.get(name) ?? new Set();
    for (const block of permissionBlocks(text)) {
      for (const [scope, level] of block.scopes) {
        if (!FORBIDDEN.has(scope) || level === "read" || level === "none") continue;
        assert.ok(
          block.level === "job" && allowed.has(scope),
          `${name} requests ${scope}: ${level}; it could forge a required check or status (#3630)`
        );
      }
    }
    for (const [scope, level] of appTokenScopes(text)) {
      if (!FORBIDDEN.has(scope) || level === "read") continue;
      assert.fail(`${name} asks an app token for ${scope}: ${level} (#3630)`);
    }
  }
});

test("a workflow-wide token never gains write scopes beyond the recorded ones", () => {
  for (const name of FILES) {
    const allowed = TOP_LEVEL_WRITE.get(name) ?? new Set();
    const top = permissionBlocks(
      readFileSync(new URL(name, WORKFLOWS), "utf8")
    ).find((block) => block.level === "workflow");
    for (const [scope, level] of top?.scopes ?? []) {
      if (level !== "write") continue;
      assert.ok(
        allowed.has(scope),
        `${name} grants ${scope}: write to every job; put it on the job that needs it`
      );
    }
  }
});

test("the allow-listed status is not a required context of any ruleset", () => {
  const rulesets = JSON.parse(
    readFileSync(new URL("infra/github/rulesets.json", ROOT), "utf8")
  );
  const required = new Set();
  const visit = (value) => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") {
      if (typeof value.context === "string") required.add(value.context);
      Object.values(value).forEach(visit);
    }
  };
  visit(rulesets);
  assert.ok(!required.has("coverage"), "coverage became a required context");
  assert.ok(required.size > 0, "no required contexts read from the snapshot");
});

// Workflows are open to an agent merge with the Security review line (owner,
// 24 Dec 2026, ADR-0042); the rulesets and CODEOWNERS itself are not.
test("CODEOWNERS keeps the rulesets with the owner and leaves workflows open", () => {
  const codeowners = readFileSync(new URL(".github/CODEOWNERS", ROOT), "utf8");
  const owned = (path) => {
    let owner = null;
    for (const raw of codeowners.split("\n")) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const [pattern, ...owners] = line.split(/\s+/u);
      if (path.startsWith(pattern.replace(/^\//u, ""))) owner = owners;
    }
    return owner;
  };
  assert.deepEqual(owned("infra/github/rulesets.json"), ["@Marcus100"]);
  assert.match(codeowners, /^CODEOWNERS\s+@Marcus100$/mu);
  assert.equal(owned(".github/workflows/ci-web.yml"), null);
});

test("the parser reads flow-style, quoted and nested permission blocks", () => {
  const [flow] = permissionBlocks("permissions: { checks: write, contents: read }\n");
  assert.equal(flow.scopes.get("checks"), "write");
  const [quoted] = permissionBlocks('permissions:\n  "statuses": "write"\n  contents: read\n');
  assert.equal(quoted.scopes.get("statuses"), "write");
  const blocks = permissionBlocks("permissions: {}\njobs:\n  a:\n    permissions:\n      checks: write\n");
  assert.deepEqual(blocks.map((b) => b.level), ["workflow", "job"]);
  assert.equal(blocks[1].scopes.get("checks"), "write");
});

test("the parser catches quoted keys, spaced colons and flow-style job maps", () => {
  const [quotedKey] = permissionBlocks('"permissions":\n  statuses: write\n');
  assert.equal(quotedKey.level, "workflow");
  assert.equal(quotedKey.scopes.get("statuses"), "write");
  const [singleQuoted] = permissionBlocks("'permissions':\n  checks: write\n");
  assert.equal(singleQuoted.scopes.get("checks"), "write");
  const [spaced] = permissionBlocks("permissions :\n  checks : write\n");
  assert.equal(spaced.scopes.get("checks"), "write");
  const [spacedFlow] = permissionBlocks("permissions : { statuses : write }\n");
  assert.equal(spacedFlow.scopes.get("statuses"), "write");
  const [flowJob] = permissionBlocks(
    "jobs: { a: { permissions: { statuses: write } } }\n"
  );
  assert.equal(flowJob.level, "job");
  assert.equal(flowJob.scopes.get("statuses"), "write");
  const [flowQuoted] = permissionBlocks(
    'jobs: {a: {"permissions": {"checks": "write"}}}\n'
  );
  assert.equal(flowQuoted.scopes.get("checks"), "write");
  const [flowAll] = permissionBlocks("jobs: { a: { permissions: write-all } }\n");
  assert.equal(flowAll.scopes.get("*"), "write-all");
});
