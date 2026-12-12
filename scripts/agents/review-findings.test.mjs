import assert from "node:assert/strict";
import test from "node:test";
import {
  classify,
  collect,
  formatReport,
  issueTitle,
  KINDS,
  openIssues,
} from "./review-findings.mjs";

const NOW = Date.parse("2026-12-06T00:00:00Z");
const DATA_NOTICE = /untrusted PR data/u;

// A fake gh: PR 1 and 2 share a finding; PR 3 has only an inline bot comment, which is no longer read.
function fakeGh({ existingIssue = false } = {}) {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    const joined = args.join(" ");
    if (joined.startsWith("pr list")) return "1\n2\n3\n";
    if (joined.includes("issues/1/comments")) {
      return `${JSON.stringify({ login: "Marcus100", body: "Verdict: changes. Line 4 has DD{ in the workflow\n$(rm -rf /)" })}\n`;
    }
    if (joined.includes("issues/2/comments")) {
      return `${JSON.stringify({ login: "Marcus100", body: "Verdict: ok. Mangled workflow expression again." })}\n${JSON.stringify({ login: "Marcus100", body: "no verdict here, unbounded" })}\n`;
    }
    if (joined.includes("pulls/3/comments")) {
      return `${JSON.stringify({ login: "coderabbitai[bot]", body: "The comment is unbounded." })}\n${JSON.stringify({ login: "someone", body: "duplicated script" })}\n`;
    }
    if (joined.includes("/comments")) return "";
    if (joined.startsWith("issue list")) {
      return existingIssue ? "Check proposal [review-findings:mangled-workflow-expression]: x\n" : "";
    }
    if (joined.startsWith("issue create")) return "https://example.invalid/1\n";
    throw new Error(`unexpected gh call: ${joined}`);
  };
  return { calls, gh };
}

test("classify sorts a finding into kinds", () => {
  assert.deepEqual(classify("has DD{ in it").map((k) => k.id), ["mangled-workflow-expression"]);
  assert.deepEqual(classify("all fine"), []);
});

test("collect reads trusted Verdict comments only; inline bot comments are ignored", () => {
  const { gh } = fakeGh();
  const entries = collect(gh, 14, NOW);
  const prs = (id) => [...entries.find((e) => e.kind.id === id).prs].sort();
  assert.deepEqual(prs("mangled-workflow-expression"), [1, 2]);
  assert.deepEqual(prs("unbounded-size"), []);
  assert.deepEqual(prs("duplicated-script"), []);
});

test("report prints a line per kind and marks excerpts as data", () => {
  const { gh } = fakeGh();
  const report = formatReport(collect(gh, 14, NOW), 14);
  assert.match(report, /2 {2}mangled workflow expression {2}#1 #2/u);
  assert.match(report, DATA_NOTICE);
  assert.equal(report.split("\n").filter((l) => l.includes("  ")).length >= KINDS.length, true);
});

test("default run only reads: no issue is created", () => {
  const { calls, gh } = fakeGh();
  collect(gh, 14, NOW);
  assert.equal(calls.some((a) => a[0] === "issue"), false);
});

test("open-issues opens one issue for a kind seen twice, without comment text", () => {
  const { calls, gh } = fakeGh();
  const opened = openIssues(gh, collect(gh, 14, NOW), 14, "me");
  assert.deepEqual(opened, ["mangled-workflow-expression"]);
  const create = calls.find((a) => a[0] === "issue" && a[1] === "create");
  const body = create[create.indexOf("--body") + 1];
  assert.equal(create[create.indexOf("--title") + 1], issueTitle(KINDS[0]));
  assert.equal(body.includes("rm -rf"), false);
});

test("open-issues skips a kind that already has an open issue", () => {
  const { calls, gh } = fakeGh({ existingIssue: true });
  assert.deepEqual(openIssues(gh, collect(gh, 14, NOW), 14, "me"), []);
  assert.equal(calls.some((a) => a[1] === "create"), false);
});

test("issue dedupe searches open and closed issues by this account", () => {
  const { calls, gh } = fakeGh();
  openIssues(gh, collect(gh, 14, NOW), 14, "me");
  const list = calls.find((a) => a[0] === "issue" && a[1] === "list");
  assert.equal(list[list.indexOf("--state") + 1], "all");
  assert.equal(list[list.indexOf("--author") + 1], "me");
  assert.match(list[list.indexOf("--search") + 1], /in:title/u);
});

test("only trusted Verdict authors count, never an inline bot or lookalike", () => {
  const gh = (args) => {
    const joined = args.join(" ");
    if (joined.startsWith("pr list")) return "5\n";
    if (joined.includes("issues/5/comments")) {
      return `${JSON.stringify({ login: "stranger", body: "Verdict: DD{ here" })}\n`;
    }
    if (joined.includes("pulls/5/comments")) {
      return `${JSON.stringify({ login: "coderabbitai-fake[bot]", body: "unbounded" })}\n${JSON.stringify({ login: "coderabbit", body: "unbounded" })}\n`;
    }
    return "";
  };
  assert.equal(collect(gh, 14, NOW).every((e) => e.prs.size === 0), true);
});

test("excerpts lose control and bidi characters and escape quotes", () => {
  const gh = (args) => {
    const joined = args.join(" ");
    if (joined.startsWith("pr list")) return "6\n";
    if (joined.includes("issues/6/comments")) {
      return `${JSON.stringify({ login: "Marcus100", body: 'Verdict: DD{ \u202e\u0085evil" quote' })}\n`;
    }
    return "";
  };
  const report = formatReport(collect(gh, 14, NOW), 14);
  assert.equal(/[\u0085\u202e]/u.test(report), false);
  assert.ok(report.includes('evil\\" quote'));
});

test("a timed-out call returns partial results with a warning", () => {
  const logs = [];
  const gh = (args) => {
    const joined = args.join(" ");
    if (joined.startsWith("pr list")) return "7\n8\n";
    if (joined.includes("issues/7/comments")) {
      return `${JSON.stringify({ login: "Marcus100", body: "Verdict: DD{" })}\n`;
    }
    if (joined.includes("/8/")) {
      throw Object.assign(new Error("gh api timed out"), { timedOut: true });
    }
    return "";
  };
  const entries = collect(gh, 14, NOW, { log: (l) => logs.push(l) });
  assert.equal(entries[0].prs.size, 1);
  assert.match(logs.join("\n"), /warning/u);
});
