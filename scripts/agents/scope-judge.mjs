#!/usr/bin/env node
// Scope judge (#3274): before a PR opens, compare the branch's changed paths with
// the areas the issue declares and flag what falls outside. Advisory by default
// for unclear cases; exit 1 only for clear out-of-scope changes.
//
// Usage: node scripts/agents/scope-judge.mjs <issue> [--branch <name>]
//          [--base origin/dev] [--repo <owner/name>] [--json] [--allow <prefix>]...
// Declared scope = every area the issue text names: a path (`apps/web/cap/...`),
// `src/<domain>`, or a bare domain, app or package name. Generated and shared
// files (openapi.json, the api-client gen tree, routes.md, alembic versions, the
// permission snapshot, docs, root lockfile) never count as out of scope.
// Verdicts: in-scope (0), unknown (0, the issue names no area; advisory),
// out-of-scope (1: a path in another area, or an owner-merge path the issue does
// not name), usage or read error (2). Missing acceptance is not judged here.
// `gh` and `git` are injected so tests run with fixtures and no network.

import { spawnSync } from "node:child_process";
import { readdirSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { GRENMET_REPO } from "../lib/repo.mjs";
import { classifyPath } from "./review-gate.mjs";

export const EXIT = { INSCOPE: 0, OUT: 1, USAGE: 2 };
const DIGITS = /^\d+$/u;
const PATH_TOKEN = /[\w.@-]+(?:\/[\w.@[\]-]+)+/gu;
const WORD = /[a-z][a-z0-9_-]{2,}/gu;
const NUL = "\0";
const LEADING_DOT_SLASH = /^\.?\//u;
const SHOWN = 12;

// Owner-merge paths come from the merge hook itself through review-gate's
// classifyPath, so this script can never drift from it. The sha is a placeholder:
// classifyPath only asks the hook about a path, with every lookup injected.
const PLACEHOLDER_SHA = "0".repeat(40);
const SHARED = [
  /^apps\/api\/fastapi\/openapi\.json$/u,
  /^apps\/api\/fastapi\/alembic\//u,
  /^apps\/api\/fastapi\/tests\/(?:snapshots\/|test_[^/]+$|conftest\.py$|factories\.py$)/u,
  /^packages\/api-client\/src\/gen\//u,
  /^docs\//u,
  /^pnpm-lock\.yaml$/u,
  /^(?:AGENTS|SESSION_LOG|README)\.md$/u,
];
const API_AREA = /^apps\/api\/fastapi\/(?:src|tests)\/([^/]+)\//u;
const APP_AREA = /^(apps\/(?:web|pwa)\/[^/]+|packages\/[^/]+)\//u;
const SCRIPT_AREA = /^(scripts\/[^/]+)\//u;
const DOT_AREA = /^(\.[\w-]+)\//u;
const SRC_DOMAIN = /^src\/([^/]+)/u;

/** The area a path belongs to, or null for shared and generated files. */
export function areaOf(path) {
  if (SHARED.some((rx) => rx.test(path))) {
    return null;
  }
  const api = path.match(API_AREA);
  if (api) {
    return `api:${api[1]}`;
  }
  const app = path.match(APP_AREA) ?? path.match(SCRIPT_AREA);
  if (app) {
    return app[1];
  }
  const dot = path.match(DOT_AREA);
  return dot ? dot[1] : null;
}

/** True for a path the merge hook sends to the owner (enforcement or agent rules). */
export const isOwnerMerge = (path, classify = classifyPath) =>
  classify(path, PLACEHOLDER_SHA) !== "ordinary";

/** Known names: api domains, web and pwa apps, packages (from the checkout). */
export function listAreas(root = ".") {
  const names = new Map();
  const add = (dir, make) => {
    try {
      for (const entry of readdirSync(`${root}/${dir}`, {
        withFileTypes: true,
      })) {
        if (entry.isDirectory() && !entry.name.startsWith("_")) {
          names.set(entry.name.toLowerCase(), make(entry.name));
        }
      }
    } catch {
      // a missing directory only means fewer names to match
    }
  };
  add("packages", (n) => `packages/${n}`);
  add("apps/pwa", (n) => `apps/pwa/${n}`);
  add("apps/web", (n) => `apps/web/${n}`);
  add("apps/api/fastapi/src", (n) => `api:${n}`);
  return names;
}

/** Areas the issue text declares. Owner-merge paths it names are `owner:<path>`. */
export function declaredAreas(text, known) {
  const areas = new Set();
  for (const token of text.match(PATH_TOKEN) ?? []) {
    const path = token.replace(LEADING_DOT_SLASH, "");
    const direct = areaOf(`${path}/`);
    if (direct) {
      areas.add(direct);
    }
    const src = path.match(SRC_DOMAIN);
    if (src) {
      areas.add(`api:${src[1]}`);
    }
    if (isOwnerMerge(`${path}/`) || isOwnerMerge(path)) {
      areas.add(`owner:${path}`);
    }
  }
  for (const word of text.toLowerCase().match(WORD) ?? []) {
    if (known.has(word)) {
      areas.add(known.get(word));
    }
  }
  return areas;
}

/** Judge changed paths against the declared areas. */
export function judge({ issueText, files, known, allow = [] }) {
  const declared = declaredAreas(issueText, known);
  const named = [...declared].filter((a) => !a.startsWith("owner:"));
  const ownerNamed = [...declared]
    .filter((a) => a.startsWith("owner:"))
    .map((a) => a.slice("owner:".length));
  const findings = [];
  for (const path of new Set(files)) {
    if (allow.some((prefix) => path.startsWith(prefix))) {
      continue;
    }
    if (isOwnerMerge(path)) {
      // Named when the issue cites a path that is this file or a parent of it.
      const mentioned = ownerNamed.some((p) => path.startsWith(p));
      if (!mentioned) {
        findings.push({ clear: true, kind: "owner-merge", path });
      }
      continue;
    }
    const area = areaOf(path);
    if (area === null || named.length === 0) {
      continue;
    }
    if (!declared.has(area)) {
      findings.push({ clear: true, kind: area, path });
    }
  }
  let verdict = "in-scope";
  if (findings.some((f) => f.clear)) {
    verdict = "out-of-scope";
  } else if (named.length === 0 && ownerNamed.length === 0) {
    verdict = "unknown";
  }
  return { declared: [...declared].sort(), findings, verdict };
}

export function render(result, issue) {
  const lines = [
    `scope-judge #${issue}: ${result.verdict.toUpperCase()}`,
    `declared: ${result.declared.join(", ") || "(the issue names no area)"}`,
  ];
  for (const f of result.findings.slice(0, SHOWN)) {
    lines.push(`  ${f.kind}: ${f.path}`);
  }
  if (result.findings.length > SHOWN) {
    lines.push(`  ... ${result.findings.length - SHOWN} more`);
  }
  if (result.verdict === "unknown") {
    lines.push(
      "  the issue names no path or domain, so nothing can be flagged"
    );
  }
  if (result.verdict === "out-of-scope") {
    lines.push(
      "  split the change, name the area in the issue, or pass --allow <prefix> if intended"
    );
  }
  return lines.join("\n");
}

function runTool(tool, args) {
  const r = spawnSync(tool, args, { encoding: "utf8" });
  if (r.status !== 0) {
    throw new Error(`${tool} ${args[0]} failed: ${r.stderr.trim()}`);
  }
  return r.stdout;
}

export const defaultGh = (args) => runTool("gh", args);
export const defaultGit = (args) => runTool("git", args);

export function parseArgs(argv) {
  const opts = {
    allow: [],
    base: "origin/dev",
    branch: "HEAD",
    json: false,
    repo: GRENMET_REPO,
  };
  const rest = [...argv];
  while (rest.length > 0) {
    const arg = rest.shift();
    if (arg === "--json") {
      opts.json = true;
    } else if (["--branch", "--base", "--repo", "--allow"].includes(arg)) {
      const value = rest.shift();
      if (!value) {
        throw new Error(`${arg} needs a value`);
      }
      if (arg === "--allow") {
        opts.allow.push(value);
      } else {
        opts[arg.slice(2)] = value;
      }
    } else if (DIGITS.test(arg) && !opts.issue) {
      opts.issue = arg;
    } else {
      throw new Error(`unexpected argument: ${arg}`);
    }
  }
  if (!opts.issue) {
    throw new Error("an issue number is required");
  }
  return opts;
}

export function run(
  argv,
  { gh = defaultGh, git = defaultGit, known, out = console.log } = {}
) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (error) {
    out(`scope-judge: ${error.message}`);
    return EXIT.USAGE;
  }
  try {
    const issue = JSON.parse(
      gh([
        "issue",
        "view",
        opts.issue,
        "--repo",
        opts.repo,
        "--json",
        "title,body,labels",
      ])
    );
    const labels = (issue.labels ?? []).map((l) => l.name ?? l).join(" ");
    // -z keeps non-ASCII paths unquoted; --end-of-options stops a ref that
    // starts with a dash from being read as an option.
    const files = git([
      "diff",
      "-z",
      "--name-only",
      "--end-of-options",
      `${opts.base}...${opts.branch}`,
    ])
      .split(NUL)
      .filter(Boolean);
    const result = judge({
      allow: opts.allow,
      files,
      issueText: [issue.title, issue.body ?? "", labels].join("\n"),
      known: known ?? listAreas(git(["rev-parse", "--show-toplevel"]).trim()),
    });
    out(opts.json ? JSON.stringify(result) : render(result, opts.issue));
    return result.verdict === "out-of-scope" ? EXIT.OUT : EXIT.INSCOPE;
  } catch (error) {
    out(`scope-judge: ${error.message}`);
    return EXIT.USAGE;
  }
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exit(run(process.argv.slice(2)));
}
