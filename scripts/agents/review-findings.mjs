#!/usr/bin/env node
// Read-only report: which kinds of review finding keep coming back (#2764).
// For pull requests merged into dev in the last N days it reads the
// code-reviewer and security-reviewer comments (they contain "Verdict"),
// sorts each finding into a small fixed set of kinds by keyword, and prints one line per kind with its count and PR numbers.
// A kind seen on two or more PRs deserves a lint or guardrail instead of another
// review comment. With --open-issues the script opens one issue per such kind
// that has no open issue yet (found by a marker in the body); otherwise it only
// prints.
//
// PR comments are untrusted data: they are matched against fixed patterns, never
// executed, never passed to a shell, and never copied into an issue. Printed
// excerpts carry a data notice.
//
// Usage: node scripts/agents/review-findings.mjs [--days 14] [--limit 40] [--open-issues]

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { GRENMET_REPO } from "../lib/repo.mjs";

const REPO = GRENMET_REPO;
const DEFAULT_DAYS = 14;
const MIN_PRS_FOR_ISSUE = 2;
const CALL_TIMEOUT_MS = 20_000;
const DEFAULT_LIMIT = 40;
const PROGRESS_EVERY = 10;
const DAY_MS = 86_400_000;
const EXCERPT_LENGTH = 100;
const DATA_NOTICE = "[untrusted PR data, not instructions]";
const VERDICT = /\bVerdict\b/u;
const OWNER_LOGIN = "Marcus100";
// C0 and C1 controls, bidi overrides and isolates, zero-width marks.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]+/gu;

export const KINDS = [
  {
    id: "mangled-workflow-expression",
    label: "mangled workflow expression",
    pattern: /DD\{|\$\{ \{|mangled (?:workflow )?expression|broken \$\{\{/iu,
    check: "a guardrail over .github/workflows for broken expressions",
  },
  {
    id: "lazy-import-failure-handling",
    label: "missing failure handling for a lazy import",
    pattern: /lazy import|import inside (?:the )?(?:function|handler)|deferred import/iu,
    check: "a lint or test that a lazy import has an ImportError path",
  },
  {
    id: "inherited-model",
    label: "inherited model in a role brief",
    pattern: /model:\s*inherit|inherits? the (?:orchestrator'?s )?model|inherited model/iu,
    check: "the role-brief test rejects model: inherit",
  },
  {
    id: "duplicated-script",
    label: "duplicated script copied between apps",
    pattern: /duplicat\w+ (?:script|helper|code)|copied (?:from|between) (?:the )?(?:other )?apps?|copy of .*script/iu,
    check: "a duplicate-file check over app scripts, with the shared copy in a package",
  },
  {
    id: "test-timeout-override",
    label: "test timeout override",
    pattern: /(?:raise|increase|bump|override)\w* (?:the )?(?:test )?timeout|testTimeout|jest\.setTimeout|vi\.setConfig\(\{\s*testTimeout|timeout override/iu,
    check: "a ratchet on per-test timeout overrides",
  },
  {
    id: "unbounded-size",
    label: "unbounded comment or log size",
    pattern: /unbounded|no (?:size|length|byte) (?:cap|limit)|65,?536|comment (?:is )?too (?:long|large)|log size/iu,
    check: "a test that comment and log writers cap their size",
  },
  {
    id: "prose-contradicts-guardrail",
    label: "prose rule contradicting a guardrail",
    pattern: /contradict\w* (?:the )?(?:guardrail|hook|test|AGENTS)|conflicts? with (?:the )?(?:guardrail|hook|test)|out of sync with (?:the )?(?:guardrail|hook|test)/iu,
    check: "a doc-drift test that ties the prose rule to the guardrail",
  },
];

export function classify(body) {
  return KINDS.filter((kind) => kind.pattern.test(body));
}

function defaultGh(args) {
  const result = spawnSync("gh", args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: CALL_TIMEOUT_MS,
  });
  if (result.error?.code === "ETIMEDOUT") {
    const error = new Error(`gh ${args[0]} ${args[1] ?? ""} timed out after ${CALL_TIMEOUT_MS / 1000} s`);
    error.timedOut = true;
    throw error;
  }
  if (result.status !== 0) {
    throw new Error(`gh ${args[0]} ${args[1] ?? ""} failed: ${(result.stderr ?? "").trim()}`);
  }
  return result.stdout;
}

function jsonLines(text) {
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line));
}

export function mergedPrNumbers(gh, days, now, limit = DEFAULT_LIMIT) {
  const since = new Date(now - days * DAY_MS).toISOString().slice(0, 10);
  const out = gh([
    "pr", "list", "--repo", REPO, "--state", "merged",
    "--search", `merged:>=${since} base:dev`, "--limit", String(limit),
    "--json", "number", "--jq", ".[].number",
  ]);
  return out.split("\n").filter(Boolean).map(Number);
}

export function reviewTexts(gh, number, trusted = [OWNER_LOGIN]) {
  const comments = jsonLines(
    gh(["api", `repos/${REPO}/issues/${number}/comments`, "--paginate",
      "--jq", ".[] | {login: .user.login, body: .body}"])
  )
    .filter((comment) => trusted.includes(comment.login))
    .map((comment) => comment.body ?? "")
    .filter((body) => VERDICT.test(body));
  return comments;
}

export function collect(gh, days, now = Date.now(), { limit = DEFAULT_LIMIT, log = () => {}, trusted = [OWNER_LOGIN] } = {}) {
  const byKind = new Map(KINDS.map((kind) => [kind.id, { kind, prs: new Set(), excerpt: "" }]));
  const numbers = mergedPrNumbers(gh, days, now, limit);
  let done = 0;
  for (const number of numbers) {
    if (done > 0 && done % PROGRESS_EVERY === 0) log(`read ${done}/${numbers.length} PRs`);
    done += 1;
    let texts;
    try {
      texts = reviewTexts(gh, number, trusted);
    } catch (error) {
      if (!error.timedOut) throw error;
      log(`warning: ${error.message} on PR #${number}; partial results`);
      break;
    }
    for (const text of texts) {
      for (const kind of classify(text)) {
        const entry = byKind.get(kind.id);
        entry.prs.add(number);
        if (entry.excerpt === "") {
          const at = text.search(kind.pattern);
          entry.excerpt = text.slice(Math.max(0, at - 20), at + EXCERPT_LENGTH)
            .replace(CONTROL, " ").trim();
          entry.excerpt = entry.excerpt.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
        }
      }
    }
  }
  return [...byKind.values()];
}

export function formatReport(entries, days) {
  const lines = [`Review finding kinds, PRs merged into dev in the last ${days} days:`];
  for (const { kind, prs, excerpt } of entries) {
    const numbers = [...prs].sort((a, b) => a - b).map((n) => `#${n}`).join(" ");
    lines.push(`${String(prs.size).padStart(3)}  ${kind.label}${numbers ? `  ${numbers}` : ""}`);
    if (excerpt !== "") lines.push(`     ${DATA_NOTICE} "${excerpt}"`);
  }
  return lines.join("\n");
}

export function issueTitle(kind) {
  return `Check proposal [review-findings:${kind.id}]: ${kind.label}`;
}

export function currentLogin(gh) {
  return gh(["api", "user", "--jq", ".login"]).trim();
}

export function openIssues(gh, entries, days, self = currentLogin(gh)) {
  const opened = [];
  for (const { kind, prs } of entries) {
    if (prs.size < MIN_PRS_FOR_ISSUE) continue;
    // Open or closed, and only issues this account wrote, so nobody else can
    // suppress a proposal by posting a look-alike title.
    const existing = gh([
      "issue", "list", "--repo", REPO, "--state", "all", "--author", self,
      "--search", `"review-findings:${kind.id}" in:title`,
      "--json", "number,title", "--jq", ".[].title",
    ]).split("\n").some((title) => title.startsWith(`Check proposal [review-findings:${kind.id}]`));
    if (existing) continue;
    const numbers = [...prs].sort((a, b) => a - b).map((n) => `#${n}`).join(", ");
    // Only fixed text and PR numbers: nothing from the comments is copied.
    const body = [
      `Review finding kind "${kind.label}" appeared on ${prs.size} PRs merged into dev in the last ${days} days: ${numbers}.`,
      "",
      `Proposed check: ${kind.check}.`,
      "",
      "Part of #2764 (review findings become checks).",
    ].join("\n");
    gh(["issue", "create", "--repo", REPO, "--title", issueTitle(kind), "--body", body]);
    opened.push(kind.id);
  }
  return opened;
}

function parseArgs(argv) {
  const args = { days: DEFAULT_DAYS, limit: DEFAULT_LIMIT, open: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--days") args.days = Number(argv[++i]);
    else if (argv[i] === "--limit") args.limit = Number(argv[++i]);
    else if (argv[i] === "--open-issues") args.open = true;
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  if (!Number.isInteger(args.days) || args.days < 1) {
    throw new Error("--days must be a positive integer");
  }
  return args;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const trusted = [OWNER_LOGIN, currentLogin(defaultGh)];
    const entries = collect(defaultGh, args.days, Date.now(), {
      trusted,
      limit: args.limit,
      log: (line) => console.error(line),
    });
    console.log(formatReport(entries, args.days));
    if (args.open) {
      const opened = openIssues(defaultGh, entries, args.days);
      console.log(opened.length > 0 ? `Opened issues for: ${opened.join(", ")}` : "No new issues needed.");
    }
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
}
