import "../lib/pin-repo.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findBlockedPattern } from "../../.claude/hooks/block-dangerous-git.mjs";
import { GRENMET_REPO } from "../lib/repo.mjs";
import {
  authorFamily,
  changesRequested,
  checkCi,
  checkCommits,
  checkFreshReview,
  checkHead,
  checkHighRisk,
  checkOwnerPaths,
  checkRiskTier,
  classifyPath,
  cleanVerdict,
  EXIT_FAIL,
  EXIT_OWNER_MERGE,
  lastVerdict,
  makeApi,
  ownWords,
  parseArgs,
  parseRecord,
  recordsIn,
  render,
  reviewerFamily,
  runGate,
  securityReviewerMissing,
  stripComments,
  toJson,
  verdictFor,
} from "./review-gate.mjs";
import { AUTOMATIC_REVIEW_HEADING } from "./review-lines.mjs";

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\/]/gu, "\\$&");

const PENDING = /pending/u;
const RISK_HIGH = /risk:high/u;
const SECURITY_LINE = /Security review/u;
const QUERY = /\?.*$/u;
const REPO_PREFIX = new RegExp(`^repos/${escapeRegExp(GRENMET_REPO)}/`, "u");
const GRAPHQL = /graphql/iu;
const PASS_HEAD = /^PASS {8}head/mu;
const BLOCKED = /^BLOCKED/mu;
const WAIT = /^WAIT:/mu;
const OWNER_MERGE = /^OWNER-MERGE/mu;
const USAGE = /Usage/u;
const FULL_SHA_HINT = /40-character/u;
const FORK = /fork PR/u;
const MERGED = /already merged/u;
const INCOMPLETE = /incomplete/u;
const BY_HAND = /not checked here; the lead checks it by hand/u;
const HAS_FINDINGS = /has findings/u;
const NO_CROSS = /no cross-family review/u;
const CAME_BACK_CLEAN = /came back clean/u;
const NO_ARGV = /no script path/u;

const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);
const FIX = "c".repeat(40);
const BASE_SHA = "e".repeat(40);
const PATH = "apps/api/fastapi/src/almanac/service.py";
const REQUIRED = new Set(["Biome Check", "CI Success", "Build Web Apps"]);
const HUMAN = { login: "Marcus100", type: "User" };
const STRANGER = { login: "someone-else", type: "User" };
const RABBIT = { login: "coderabbitai[bot]", type: "Bot" };
const CODEX_APP = { login: "chatgpt-codex-connector[bot]", type: "Bot" };
const GATE = fileURLToPath(new URL("./review-gate.mjs", import.meta.url));

const comment = (body, extra = {}) => ({
  author_association: "OWNER",
  body,
  created_at: "2026-11-30T12:00:00Z",
  html_url: "https://github.test/c/1",
  user: HUMAN,
  ...extra,
});

const record = (
  heading,
  reviewer,
  sha = HEAD,
  verdict = "no blocking findings"
) =>
  `**${heading}**\n\nReviewer: ${reviewer}\nHead: \`${sha}\`\n\nFindings: none.\n\nVerdict: ${verdict}`;

const fresh = (
  reviewer = "code-reviewer",
  sha = HEAD,
  verdict = "no blocking findings",
  extra = {}
) => comment(record("Fresh-context review", reviewer, sha, verdict), extra);

const cross = (
  reviewer = "Codex",
  sha = HEAD,
  verdict = "no blocking findings",
  extra = {}
) =>
  comment(record(`Cross-family review: ${reviewer}`, reviewer, sha, verdict), {
    created_at: "2026-11-30T12:30:00Z",
    ...extra,
  });

const run = (name, conclusion = "success", id = 1) => ({
  conclusion,
  id,
  name,
  status: "completed",
});

const commitEntry = (sha, message, date = "2026-11-30T09:00:00Z") => ({
  commit: { committer: { date }, message },
  sha,
});

const REPO_REF = { full_name: GRENMET_REPO };
const CODERABBIT_RUN = {
  app: { slug: "coderabbitai" },
  conclusion: "success",
  id: 9,
  name: "CodeRabbit",
  status: "completed",
};

function data(overrides = {}) {
  const commits = overrides.commits ?? [
    commitEntry(HEAD, "feat(api): example"),
    commitEntry(FIX, "fix(api): handle empty case", "2026-11-30T10:30:00Z"),
  ];
  const files = overrides.files ?? [{ filename: PATH }];
  const base = {
    checkRuns: [
      run("Biome Check"),
      run("CI Success"),
      run("Build Web Apps"),
      CODERABBIT_RUN,
    ],
    ownersOf: () => [],
    commitFiles: (sha) => (sha === FIX ? new Set([PATH]) : new Set()),
    head: HEAD,
    issueComments: [fresh()],
    number: 7,
    required: REQUIRED,
    reviewComments: [],
    reviews: [],
    statuses: [],
  };
  const pull = {
    base: { ref: "dev", repo: REPO_REF },
    body: "Fixes #1",
    changed_files: files.length,
    commits: commits.length,
    draft: false,
    head: { repo: REPO_REF, sha: HEAD },
    labels: [{ name: "risk:standard" }],
    merged_at: null,
    state: "open",
  };
  return {
    ...base,
    ...overrides,
    commits,
    files,
    pull: { ...pull, ...overrides.pull },
  };
}

// 1. Head
test("head passes on an open dev PR and pins to the head sha", () => {
  assert.equal(checkHead(data()).status, "PASS");
  assert.equal(checkHead(data(), HEAD).status, "PASS");
});

test("head fails on a moved head, a draft, a closed PR or a non-dev base", () => {
  assert.equal(checkHead(data(), OLD).status, "FAIL");
  assert.equal(checkHead(data({ pull: { draft: true } })).status, "FAIL");
  assert.equal(checkHead(data({ pull: { state: "closed" } })).status, "FAIL");
  const staging = data({ pull: { base: { ref: "staging", repo: REPO_REF } } });
  assert.equal(checkHead(staging).status, "FAIL");
});

test("head fails on an already merged PR", () => {
  const merged = checkHead(
    data({ pull: { merged_at: "2026-11-30T12:00:00Z", state: "closed" } })
  );
  assert.equal(merged.status, "FAIL");
  assert.match(merged.details.join(" "), MERGED);
});

test("head fails on a fork PR", () => {
  const fork = checkHead(
    data({
      pull: { head: { repo: { full_name: "stranger/grenmet" }, sha: HEAD } },
    })
  );
  assert.equal(fork.status, "FAIL");
  assert.match(fork.details.join(" "), FORK);
});

test("head fails when the file or commit list is shorter than GitHub's count", () => {
  assert.match(
    checkHead(data({ pull: { changed_files: 5 } })).details.join(" "),
    INCOMPLETE
  );
  assert.match(
    checkHead(data({ pull: { commits: 300 } })).details.join(" "),
    INCOMPLETE
  );
});

// 2. CI
test("ci passes when every required check and both gate jobs are green", () => {
  assert.equal(checkCi(data(), REQUIRED).status, "PASS");
});

test("ci fails on a red or never-reported required check", () => {
  const red = data({
    checkRuns: [run("Biome Check", "failure"), run("CI Success")],
  });
  const outcome = checkCi(red, REQUIRED);
  assert.equal(outcome.status, "FAIL");
  assert.deepEqual(outcome.details, [
    "Biome Check: fail",
    "Build Web Apps: missing",
  ]);
});

test("ci says WAIT, not FAIL, while required checks are still running", () => {
  const pending = data({
    checkRuns: [
      run("Biome Check"),
      { id: 2, name: "Build Web Apps", status: "in_progress" },
    ],
  });
  const outcome = checkCi(pending, REQUIRED);
  assert.equal(outcome.status, "WAIT");
  assert.match(outcome.details[0], PENDING);
});

test("ci reads the latest rerun and falls back to commit statuses", () => {
  const rerun = data({
    checkRuns: [
      run("Biome Check", "failure", 1),
      run("Biome Check", "success", 2),
      run("CI Success"),
    ],
    statuses: [{ context: "Build Web Apps", state: "success" }],
  });
  assert.equal(checkCi(rerun, REQUIRED).status, "PASS");
});

test("ci fails closed when the required list is unknown", () => {
  assert.equal(checkCi(data(), null).status, "FAIL");
});

// 3. Risk tier
test("risk tier passes when the label is at or above the computed tier", () => {
  assert.equal(checkRiskTier(data()).status, "PASS");
  const docs = data({ files: [{ filename: "docs/example.md" }] });
  assert.equal(checkRiskTier(docs).status, "PASS");
});

test("risk tier fails on a missing label or one below the paths", () => {
  assert.equal(checkRiskTier(data({ pull: { labels: [] } })).status, "FAIL");
  const migration = data({
    files: [{ filename: "apps/api/fastapi/alembic/versions/x.py" }],
  });
  const outcome = checkRiskTier(migration);
  assert.equal(outcome.status, "FAIL");
  assert.match(outcome.summary, RISK_HIGH);
});

test("risk tier counts the old name of a renamed file", () => {
  const renamed = data({
    files: [
      {
        filename: "docs/moved.yml",
        previous_filename: ".github/workflows/ci.yml",
      },
    ],
  });
  assert.equal(checkRiskTier(renamed).status, "FAIL");
});

// 4. Fresh-context review
test("records need a heading, a known reviewer, a Head line and a Verdict line", () => {
  assert.deepEqual(
    parseRecord(record("Fresh-context review", "code-reviewer")),
    {
      head: HEAD,
      kind: "fresh",
      reviewer: "code-reviewer",
      verdict: "no blocking findings",
    }
  );
  assert.equal(parseRecord("Thanks, merged after the review."), null);
  const prose = parseRecord("Review record for a PR: no reviewer was used.");
  assert.equal(prose.reviewer, null);
  assert.equal(prose.head, null);
  const noReviewer = parseRecord(
    `**Review record**\nno reviewer ran\nHead: ${HEAD}\nVerdict: clean`
  );
  assert.equal(noReviewer.reviewer, null);
  assert.equal(parseRecord(record("Review record", "someone")).reviewer, null);
});

test("a quoted or fenced review is not a review by the one who copied it", () => {
  const clean = record("Fresh-context review", "code-reviewer");
  const quote = (text, mark = "> ") => text.replaceAll(/^/gmu, mark);
  for (const copied of [
    quote(clean),
    quote(clean, ">"),
    quote(clean, "  > > "),
    quote(clean, "- > "),
    `\`\`\`text\n${clean}\n\`\`\``,
    `~~~\n${clean}`,
  ]) {
    assert.equal(parseRecord(copied), null, copied);
    assert.equal(parseRecord(`${copied}\n\nThis is still broken.`), null);
  }
  // A code span is no fence, and nobody knows what an open fence hides.
  const later = "Verdict: changes requested";
  assert.equal(
    parseRecord(`${clean}\n\`\`\`--force\`\`\` deletes data.\n${later}`)
      .verdict,
    "changes requested"
  );
  assert.equal(parseRecord(`${clean}\n\`\`\`\n${later}`).verdict, null);
  // The writer's own lines decide, whatever is quoted between or below them.
  const own = clean.replace("no blocking findings", "blocking: see below");
  assert.equal(
    parseRecord(`${own}\n\n${quote(clean)}`).verdict,
    "blocking: see below"
  );
});

test("two reviews in one comment approve nothing", () => {
  const code = record("Fresh-context review", "code-reviewer");
  const security = record("Fresh-context review", "security-reviewer");
  const blocked = code.replace("no blocking findings", "blocking findings");
  for (const both of [
    `${blocked}\n\n${security}`,
    `${code}\n\n${security}`,
    // A second review without its own Reviewer line, or under a free heading.
    `${blocked}\n\n**Security review**\nVerdict: no open findings`,
    `${blocked}\n\n**Review record**\nVerdict: clean`,
    `${blocked}\n\n${code}`,
    `${code}\n\n${record("Cross-family review: codex", "codex")}`,
    `${code}\n\nHead: ${"b".repeat(40)}`,
  ]) {
    const found = recordsIn(both);
    assert.ok(found.length > 0);
    for (const { verdict } of found) assert.equal(verdict, null, both);
  }
  // Each reviewer named there loses an earlier approval.
  const comments = [comment(code), comment(security)];
  const after = data({
    issueComments: [...comments, comment(`${blocked}\n\n${security}`)],
  });
  assert.equal(checkFreshReview(after).status, "FAIL");
  // The first sentence of a report may repeat the heading or the head.
  const wordy = `${code.replace("Verdict", `Delta review since ${"c".repeat(9)}.\nHead: ${HEAD}\nVerdict`)}`;
  assert.equal(recordsIn(wordy).length, 1);
  assert.equal(parseRecord(wordy).verdict, "no blocking findings");
});

test("no tag survives in copied text, also when removing one joins another", () => {
  const { copied } = ownWords("<pre>\n<<b>b>Verdict: blocking\n</pre>");
  assert.equal(copied.trim(), "Verdict: blocking");
});

test("a copied review never approves, but its objection counts", () => {
  const clean = record("Fresh-context review", "code-reviewer");
  const blocked = clean.replace("no blocking findings", "blocking findings");
  const each = (text, mark) => text.replaceAll(/^/gmu, mark);
  for (const copy of [
    (text) => each(text, "> "),
    (text) => each(text, "    "),
    (text) => each(text, "\t"),
    (text) => `\`\`\`\n${text}\n\`\`\``,
    (text) => `<pre>\n${text}\n</pre>`,
    (text) => `<PRE>${text}</PRE>`,
    (text) => `See:\n<blockquote>\n\n${text}\n\n</blockquote>`,
    (text) => `<code>x</code> <pre>\n${text}\n</pre>`,
    (text) =>
      `<blockquote>\n<blockquote>x</blockquote>\n${text}\n</blockquote>`,
    (text) => `<pre>\n${text}`,
  ]) {
    assert.deepEqual(recordsIn(copy(clean)), [], copy(clean));
    assert.equal(parseRecord(copy(blocked)).verdict, "blocking findings");
    const after = data({
      issueComments: [comment(clean), comment(copy(blocked))],
    });
    assert.equal(checkFreshReview(after).status, "FAIL", copy(blocked));
    // Under an approval of the same or of another reviewer it counts as well.
    assert.equal(parseRecord(`${clean}\n\n${copy(blocked)}`).verdict, null);
    const other = copy(blocked.replace("code-reviewer", "security-reviewer"));
    const names = recordsIn(`${clean}\n\n${other}`).map((r) => r.reviewer);
    if (!other.startsWith("<pre>\n") || other.endsWith("</pre>"))
      assert.deepEqual(names, ["code-reviewer", "security-reviewer"]);
  }
  // A quoted or indented line opens nothing for the lines after it.
  for (const line of ["> wrapped in <pre>", "    <code>", "> ```"])
    assert.equal(
      parseRecord(`${line}\n\n${clean}`).verdict,
      "no blocking findings"
    );
  // A tag that is only named in a code span copies nothing.
  const named = clean.replace("Verdict", "The `<pre>` tag is closed.\nVerdict");
  assert.equal(parseRecord(named).verdict, "no blocking findings");
});

test("a comment edited into an objection counts from the edit, an edited approval does not", () => {
  const clean = record("Fresh-context review", "code-reviewer");
  const blocked = clean.replace("no blocking findings", "blocking findings");
  const at = (body, created, updated = created) =>
    comment(body, {
      created_at: `2026-12-27T0${created}:00:00Z`,
      updated_at: `2026-12-27T0${updated}:00:00Z`,
    });
  const edited = data({ issueComments: [at(blocked, 1, 3), at(clean, 2)] });
  assert.equal(checkFreshReview(edited).status, "FAIL");
  const typo = data({ issueComments: [at(clean, 1, 3), at(blocked, 2)] });
  assert.equal(checkFreshReview(typo).status, "FAIL");
});

test("the comment of the automatic review is never a review record", () => {
  const text = record("Fresh-context review", "code-reviewer");
  const automatic = `${AUTOMATIC_REVIEW_HEADING} at \`${HEAD}\`\n\n${text}`;
  assert.equal(parseRecord(automatic), null);
  assert.equal(parseRecord(`\n ${automatic}`), null);
  const only = data({ issueComments: [comment(automatic)] });
  assert.equal(checkFreshReview(only).status, "FAIL");
  // A record beside it counts as before.
  const both = data({ issueComments: [fresh(), comment(automatic)] });
  assert.equal(checkFreshReview(both).status, "PASS");
});

test("a body whose own verdicts disagree approves nothing; a clean verdict is required", () => {
  assert.equal(
    lastVerdict(
      "Verdict: blocking findings\n...\n**Verdict: no blocking findings**"
    ),
    null
  );
  assert.equal(lastVerdict("Verdict: clean\nVerdict: blocking"), "blocking");
  assert.equal(lastVerdict("Verdict: clean\nVerdict: approved"), "approved");
  assert.equal(lastVerdict("The verdict was fine. no Verdict: here"), null);
  for (const verdict of [
    "no blocking findings",
    "no open findings",
    "clean",
    "approve",
    "pass",
    "LGTM",
  ])
    assert.ok(cleanVerdict(verdict), verdict);
  assert.ok(cleanVerdict(`no blocking findings (head ${HEAD})`, HEAD));
  assert.ok(cleanVerdict(`clean (${HEAD})`, HEAD));
  assert.ok(!cleanVerdict(`clean (head ${OLD})`, HEAD));
  assert.ok(!cleanVerdict(`clean (head ${HEAD})`));
  assert.ok(!cleanVerdict("no blocking findings (see the notes above)"));
  assert.ok(!cleanVerdict("no blocking findings (head abc1234)"));
  assert.equal(
    lastVerdict(
      "Verdict: blocking findings\n<!--\nVerdict: no blocking findings\n-->"
    ),
    "blocking findings"
  );
  for (const verdict of [
    "blocking findings",
    "one major, being fixed",
    "no blocking findings, but one major remains",
    "clean except the migration",
    "pass with caveats",
    null,
  ])
    assert.ok(!cleanVerdict(verdict), String(verdict));
});

test("fresh review passes on a member's clean record for the head", () => {
  assert.equal(checkFreshReview(data()).status, "PASS");
  const reviewBody = data({
    issueComments: [],
    reviews: [{ ...fresh(), submitted_at: "2026-11-30T12:00:00Z" }],
  });
  assert.equal(checkFreshReview(reviewBody).status, "PASS");
});

test("fresh review fails for an older head, a bot, a non-member or no Verdict line", () => {
  for (const issueComments of [
    [fresh("code-reviewer", OLD)],
    [fresh("code-reviewer", HEAD, undefined, { user: RABBIT })],
    [
      fresh("code-reviewer", HEAD, undefined, {
        author_association: "CONTRIBUTOR",
        user: STRANGER,
      }),
    ],
    [
      comment(
        `**Fresh-context review**\nReviewer: code-reviewer\nHead: ${HEAD}`
      ),
    ],
  ])
    assert.equal(checkFreshReview(data({ issueComments })).status, "FAIL");
});

test("fresh review fails when a reviewer's latest record is blocking", () => {
  const blocking = data({
    issueComments: [
      fresh(),
      fresh("code-reviewer", HEAD, "one major, being fixed", {
        created_at: "2026-11-30T13:00:00Z",
      }),
    ],
  });
  assert.equal(checkFreshReview(blocking).status, "FAIL");
});

test("one reviewer's later record cannot override another's blocking verdict", () => {
  const mixed = data({
    issueComments: [
      fresh("code-reviewer", HEAD, "blocking findings"),
      fresh("security-reviewer", HEAD, "no open findings", {
        created_at: "2026-11-30T13:00:00Z",
      }),
      cross("Codex", HEAD, "no blocking findings", {
        created_at: "2026-11-30T14:00:00Z",
      }),
    ],
  });
  assert.equal(checkFreshReview(mixed).status, "FAIL");
});

// 5. risk:high
const SECURITY_BODY = `Fixes #1\nAuthor: claude\n\nSecurity review: no open findings (security-reviewer, ${HEAD})`;
const high = (overrides = {}) =>
  data({
    ...overrides,
    pull: {
      body: SECURITY_BODY,
      labels: [{ name: "risk:high" }],
      ...overrides.pull,
    },
  });
const appReview = (state, body = "") => ({
  body,
  commit_id: HEAD,
  state,
  submitted_at: "2026-11-30T12:00:00Z",
  user: CODEX_APP,
});

test("high risk is skipped below risk:high", () => {
  assert.equal(checkHighRisk(data()).status, "SKIP");
});

test("high risk passes with the security line and a clean cross-family record", () => {
  assert.equal(
    checkHighRisk(high({ issueComments: [fresh(), cross()] })).status,
    "PASS"
  );
  const claudeReviewsCodex = high({
    issueComments: [fresh(), cross("code-reviewer")],
    pull: { body: SECURITY_BODY.replace("Author: claude", "Author: codex") },
  });
  assert.equal(checkHighRisk(claudeReviewsCodex).status, "PASS");
  const app = high({ reviews: [appReview("APPROVED")] });
  assert.equal(checkHighRisk(app).status, "PASS");
});

test("high risk: the connector's own approval is no clean cross-family review", () => {
  for (const body of ["", `Verdict: no blocking findings (${HEAD})`]) {
    const alone = high({ reviews: [appReview("APPROVED", body)] });
    assert.match(checkHighRisk(alone).details.join(" "), NO_CROSS);
  }
  const besideRecord = high({
    issueComments: [cross()],
    reviews: [appReview("APPROVED")],
  });
  assert.match(checkHighRisk(besideRecord).details.join(" "), CAME_BACK_CLEAN);
  const objection = high({
    issueComments: [cross()],
    reviews: [appReview("CHANGES_REQUESTED")],
  });
  assert.match(checkHighRisk(objection).details.join(" "), HAS_FINDINGS);
});

test("high risk fails on a stale security sha", () => {
  const stale = high({
    issueComments: [cross()],
    pull: {
      body: `Security review: no open findings (security-reviewer, ${OLD})`,
    },
  });
  const outcome = checkHighRisk(stale);
  assert.equal(outcome.status, "FAIL");
  assert.match(outcome.details[0], SECURITY_LINE);
});

test("high risk: a missing or old cross-family record is left to the lead and never fails", () => {
  const noCross = checkHighRisk(high({ issueComments: [cross("Codex", OLD)] }));
  assert.equal(noCross.status, "PASS");
  assert.match(noCross.details.join(" "), BY_HAND);
  const none = checkHighRisk(high({}));
  assert.equal(none.status, "PASS");
});

test("high risk: a blocking cross-family verdict is reported but never gates", () => {
  const blocking = checkHighRisk(
    high({ issueComments: [cross("Codex", HEAD, "blocking findings")] })
  );
  assert.equal(blocking.status, "PASS");
  assert.match(blocking.details.join(" "), HAS_FINDINGS);
  const changesRequested = checkHighRisk(
    high({
      reviews: [
        appReview("CHANGES_REQUESTED", "Verdict: no blocking findings"),
      ],
    })
  );
  assert.equal(changesRequested.status, "PASS");
  assert.match(changesRequested.details.join(" "), HAS_FINDINGS);
});

// 6. CodeRabbit
test("the safety hook lets agents post answers as PR comments but not thread replies", () => {
  assert.equal(
    findBlockedPattern(
      `gh api repos/${GRENMET_REPO}/issues/7/comments -F body=@answers.md`
    ),
    undefined
  );
  assert.notEqual(
    findBlockedPattern(
      `gh api -X POST repos/${GRENMET_REPO}/pulls/7/comments/11/replies -F body=@reply.md`
    ),
    undefined
  );
});

// 7. Commits
test("commits pass without and fail with a co-author trailer", () => {
  assert.equal(checkCommits(data()).status, "PASS");
  const trailer = data({
    commits: [commitEntry(FIX, "fix: x\n\nCo-Authored-By: Someone <a@b.test>")],
  });
  assert.equal(checkCommits(trailer).status, "FAIL");
});

// 8. Owner paths, classified by the real safety hook
test("the safety hook classifies enforcement, agent-rules and ordinary paths", () => {
  assert.equal(classifyPath(".claude/settings.json", HEAD), "owner");
  assert.equal(classifyPath(".github/CODEOWNERS", HEAD), "owner");
  assert.equal(classifyPath("infra/github/rulesets.json", HEAD), "owner");
  // Sensitive, and open to an agent with the Security review line (24 Dec 2026).
  for (const path of [
    ".github/workflows/ci.yml",
    "infra/docker/docker-compose.deploy.yml",
    "scripts/agents/review-gate.mjs",
    "package.json",
  ])
    assert.equal(classifyPath(path, HEAD), "agent-rules", path);
  assert.equal(classifyPath("docs/agents/workflow.md", HEAD), "agent-rules");
  assert.equal(
    classifyPath(".claude/skills/commit/SKILL.md", HEAD),
    "agent-rules"
  );
  assert.equal(classifyPath("AGENTS.md", HEAD), "agent-rules");
  assert.equal(classifyPath("apps/web/gms/src/page.tsx", HEAD), "ordinary");
  assert.equal(classifyPath("apps/web/gms/AGENTS.md", HEAD), "ordinary");
});

test("owner paths pass for ordinary files and stop on owner-merge files", () => {
  assert.equal(checkOwnerPaths(data()).status, "PASS");
  const enforcement = data({ files: [{ filename: ".mcp.json" }] });
  assert.equal(checkOwnerPaths(enforcement).status, "OWNER-MERGE");
  const renamedOut = data({
    files: [
      { filename: "docs/hooks.mjs", previous_filename: ".claude/hooks/x.mjs" },
    ],
  });
  assert.equal(checkOwnerPaths(renamedOut).status, "OWNER-MERGE");
});

test("agent-rules paths pass with the Security review line for the head, else fail", () => {
  const files = [{ filename: "docs/agents/workflow.md" }];
  const line = `Security review: no open findings (security-reviewer, ${HEAD})`;
  const ok = checkOwnerPaths(data({ files, pull: { body: line } }));
  assert.equal(ok.status, "PASS");
  assert.ok(ok.details.some((entry) => entry.startsWith("agent-rules:")));
  const stale = checkOwnerPaths(
    data({
      files,
      pull: {
        body: `Security review: no open findings (security-reviewer, ${OLD})`,
      },
    })
  );
  assert.equal(stale.status, "FAIL");
  assert.ok(stale.details.some((entry) => entry.includes("Security review")));
  // Enforcement wins even when the line is present.
  const mixed = checkOwnerPaths(
    data({
      files: [...files, { filename: ".mcp.json" }],
      pull: { body: line },
    })
  );
  assert.equal(mixed.status, "OWNER-MERGE");
});

test("owner paths fail closed on an unexpected hook message", () => {
  assert.equal(checkOwnerPaths(data(), () => "something new").status, "FAIL");
});

// Wiring
const RULESETS = [
  {
    name: "Protect dev",
    rules: [
      {
        parameters: {
          required_status_checks: [...REQUIRED].map((context) => ({
            context,
          })),
        },
        type: "required_status_checks",
      },
    ],
  },
];

function pagesFor(overrides = {}) {
  const d = data();
  return {
    [`commits/${HEAD}/check-runs`]: d.checkRuns,
    [`commits/${HEAD}/status`]: { statuses: [] },
    [`commits/${FIX}`]: { files: [{ filename: PATH }] },
    "contents/.github/CODEOWNERS": {
      content: Buffer.from("/infra/ @team\n/infra/open/").toString("base64"),
    },
    "branches/dev": { commit: { sha: BASE_SHA } },
    "contents/infra/github/rulesets.json": {
      content: Buffer.from(JSON.stringify(RULESETS)).toString("base64"),
    },
    "issues/7/comments": d.issueComments,
    "pulls/7": d.pull,
    "pulls/7/comments": [],
    "pulls/7/commits": d.commits,
    "pulls/7/files": d.files,
    "pulls/7/reviews": [],
    ...overrides,
  };
}

function fakeApi(pages, calls = []) {
  return (path, options = {}) => {
    calls.push({ options, path });
    const key = path.replace(QUERY, "").replace(REPO_PREFIX, "");
    if (!(key in pages)) throw new Error(`unexpected ${path}`);
    return pages[key];
  };
}

test("runGate exits 0 when every check passes and prints the merge command", () => {
  const calls = [];
  const outcome = runGate(7, { api: fakeApi(pagesFor(), calls) });
  assert.equal(outcome.exitCode, 0, render(7, outcome));
  assert.ok(
    calls.every(({ path }) => path.startsWith(`repos/${GRENMET_REPO}/`))
  );
  assert.ok(calls.every(({ path }) => !GRAPHQL.test(path)));
  assert.ok(calls.some(({ path }) => path.endsWith("branches/dev")));
  assert.ok(
    calls.some(({ path }) => path.endsWith(`rulesets.json?ref=${BASE_SHA}`))
  );
  const text = render(7, outcome);
  assert.match(text, PASS_HEAD);
  assert.ok(text.endsWith(`--match-head-commit ${HEAD}`));
});

test("runGate exits 1 on FAIL, 1 with a WAIT line on pending CI, and 3 on owner-merge", () => {
  const failing = runGate(7, {
    api: fakeApi(pagesFor({ "issues/7/comments": [] })),
  });
  assert.equal(failing.exitCode, EXIT_FAIL);
  assert.match(render(7, failing), BLOCKED);
  const waiting = runGate(7, {
    api: fakeApi(
      pagesFor({
        [`commits/${HEAD}/check-runs`]: [
          run("Biome Check"),
          run("CI Success"),
          { id: 3, name: "Build Web Apps", status: "queued" },
          CODERABBIT_RUN,
        ],
      })
    ),
  });
  assert.equal(waiting.exitCode, EXIT_FAIL);
  assert.match(render(7, waiting), WAIT);
  const owner = runGate(7, {
    api: fakeApi(
      pagesFor({ "pulls/7/files": [{ filename: ".husky/pre-push" }] })
    ),
  });
  assert.equal(owner.exitCode, EXIT_OWNER_MERGE);
  assert.match(render(7, owner), OWNER_MERGE);
});

test("FAIL and OWNER-MERGE together exit 3 and still print the FAIL", () => {
  const both = runGate(7, {
    api: fakeApi(
      pagesFor({
        "issues/7/comments": [],
        "pulls/7/files": [{ filename: ".husky/pre-push" }],
      })
    ),
  });
  assert.equal(both.exitCode, EXIT_OWNER_MERGE);
  assert.ok(both.results.some((entry) => entry.status === "FAIL"));
});

test("the structured result carries the verdict and matches the exit code", () => {
  const owner = runGate(7, {
    api: fakeApi(
      pagesFor({ "pulls/7/files": [{ filename: ".husky/pre-push" }] })
    ),
  });
  assert.equal(owner.verdict, "owner-merge");
  const parsed = JSON.parse(toJson(7, owner));
  assert.equal(parsed.verdict, "owner-merge");
  assert.equal(parsed.exitCode, EXIT_OWNER_MERGE);
  assert.equal(parsed.number, 7);
  assert.equal(verdictFor([{ status: "WAIT" }]), "wait");
  assert.equal(verdictFor([{ status: "WAIT" }, { status: "FAIL" }]), "blocked");
  assert.equal(
    verdictFor([{ status: "PASS" }, { status: "SKIP" }]),
    "merge-ok"
  );
});

test("runGate fails when GitHub or the rulesets cannot be read", () => {
  const outcome = runGate(7, { api: fakeApi({}) });
  assert.equal(outcome.exitCode, EXIT_FAIL);
  assert.equal(outcome.results[0].status, "FAIL");
  const { "contents/infra/github/rulesets.json": _rulesets, ...pages } =
    pagesFor();
  assert.equal(runGate(7, { api: fakeApi(pages) }).exitCode, EXIT_FAIL);
});

test("makeApi calls gh api over REST and flattens slurped pages", () => {
  const seen = [];
  const exec = (program, args) => {
    seen.push([program, ...args]);
    return args.includes("--slurp")
      ? JSON.stringify([[{ id: 1 }], [{ id: 2 }]])
      : JSON.stringify({ id: 3 });
  };
  const api = makeApi(exec);
  assert.deepEqual(api("repos/x/y/pulls/1/files", { paginate: true }), [
    { id: 1 },
    { id: 2 },
  ]);
  assert.deepEqual(api("repos/x/y/pulls/1"), { id: 3 });
  assert.deepEqual(seen[0], [
    "gh",
    "api",
    "repos/x/y/pulls/1/files",
    "--paginate",
    "--slurp",
  ]);
  const checkRuns = makeApi(() =>
    JSON.stringify([{ check_runs: [{ id: 1 }], total_count: 1 }])
  );
  assert.deepEqual(checkRuns("x", { paginate: true }), [{ id: 1 }]);
});

test("parseArgs takes a PR number and an optional full sha", () => {
  assert.deepEqual(parseArgs(["12"]), {
    expectedSha: undefined,
    json: false,
    number: 12,
  });
  assert.deepEqual(parseArgs(["12", "--sha", HEAD, "--json"]), {
    expectedSha: HEAD,
    json: true,
    number: 12,
  });
  assert.throws(() => parseArgs(["12", "--bogus"]), USAGE);
  assert.throws(() => parseArgs([]), USAGE);
  assert.throws(() => parseArgs(["12", "--sha", "abc"]), FULL_SHA_HINT);
});

const FAKE_GH = (fixtures) => `#!/usr/bin/env node
const pages = JSON.parse(require("node:fs").readFileSync(${JSON.stringify(fixtures)}, "utf8"));
const [, path, ...flags] = process.argv.slice(2);
const key = path.split("?")[0].replace(${JSON.stringify(`repos/${GRENMET_REPO}/`)}, "");
if (!(key in pages)) { process.stderr.write("no fixture " + key); process.exit(1); }
const data = pages[key];
process.stdout.write(JSON.stringify(flags.includes("--slurp") ? [data] : data));
`;

test("the CLI run through a symlink prints the report and exits non-zero", () => {
  const dir = mkdtempSync(join(tmpdir(), "review-gate-"));
  try {
    const fixtures = join(dir, "fixtures.json");
    writeFileSync(
      fixtures,
      JSON.stringify(pagesFor({ "issues/7/comments": [] }))
    );
    // A fake `gh` on PATH answers from the fixtures; nothing touches the network.
    const gh = join(dir, "gh");
    writeFileSync(gh, FAKE_GH(fixtures));
    chmodSync(gh, 0o755);
    const link = join(dir, "review-gate");
    symlinkSync(GATE, link);
    const cli = spawnSync(process.execPath, [link, "7"], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
    });
    assert.ok(cli.stdout.includes("review-gate PR #7"), cli.stderr);
    assert.match(cli.stdout, BLOCKED);
    assert.equal(cli.status, EXIT_FAIL);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

// Rounds 3 and 4 of review: families, CodeRabbit evidence, body formats.
test("the author family comes from the PR body or a codex/ branch", () => {
  assert.equal(authorFamily({ body: "Author: Claude" }), "claude");
  assert.equal(authorFamily({ body: "**Author:** codex" }), "codex");
  assert.equal(
    authorFamily({ body: "Fixes #1", head: { ref: "codex/fix-x" } }),
    "codex"
  );
  assert.equal(
    authorFamily({ body: "<!-- Author: codex -->", head: { ref: "fix/x" } }),
    null
  );
});

test("an author line with text after the family is not a declaration", () => {
  const head = { ref: "fix/x" };
  assert.equal(authorFamily({ body: "Author: codex (default)", head }), null);
  assert.equal(authorFamily({ body: "Author: claude, codex", head }), null);
  assert.equal(authorFamily({ body: "Author: codex.", head }), "codex");
});

test("high risk is advisory without an author family and ignores same-family records", () => {
  const unknown = high({
    issueComments: [cross()],
    pull: {
      body: `Security review: no open findings (security-reviewer, ${HEAD})`,
    },
  });
  assert.equal(checkHighRisk(unknown).status, "PASS");
  const sameFamily = high({ issueComments: [cross("code-reviewer")] });
  assert.equal(checkHighRisk(sameFamily).status, "PASS");
  assert.match(checkHighRisk(sameFamily).details.join(" "), NO_CROSS);
  const codexAuthorCodexReview = high({
    issueComments: [cross("Codex")],
    pull: { body: SECURITY_BODY.replace("Author: claude", "Author: codex") },
  });
  assert.equal(checkHighRisk(codexAuthorCodexReview).status, "PASS");
});

test("a member's GitHub review that requests changes blocks until a later decision", () => {
  const review = (state, at) => ({
    author_association: "MEMBER",
    body: "",
    commit_id: OLD,
    state,
    submitted_at: at,
    user: { login: "teammate", type: "User" },
  });
  const requested = data({
    reviews: [review("CHANGES_REQUESTED", "2026-11-30T10:00:00Z")],
  });
  assert.deepEqual(changesRequested(requested), ["teammate"]);
  assert.equal(checkFreshReview(requested).status, "FAIL");
  const commentedLater = data({
    reviews: [
      review("CHANGES_REQUESTED", "2026-11-30T10:00:00Z"),
      review("COMMENTED", "2026-11-30T11:00:00Z"),
    ],
  });
  assert.equal(checkFreshReview(commentedLater).status, "FAIL");
  const approvedLater = data({
    reviews: [
      review("CHANGES_REQUESTED", "2026-11-30T10:00:00Z"),
      review("APPROVED", "2026-11-30T11:00:00Z"),
    ],
  });
  assert.equal(checkFreshReview(approvedLater).status, "PASS");
});

test("only the pinned Codex app login counts as a Codex app review", () => {
  for (const user of [
    { login: "codex-impostor[bot]", type: "Bot" },
    { login: "chatgpt-codex-connector[bot]", type: "User" },
  ]) {
    const impostor = high({
      issueComments: [cross()],
      reviews: [{ ...appReview("CHANGES_REQUESTED"), user }],
    });
    const details = checkHighRisk(impostor).details.join(" ");
    assert.match(details, CAME_BACK_CLEAN, user.login);
    assert.doesNotMatch(details, HAS_FINDINGS, user.login);
  }
});

test("imported with no script path, the gate prints an error and exits 2", () => {
  const cli = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `await import(${JSON.stringify(pathToFileURL(GATE).href)});`,
    ],
    { encoding: "utf8" }
  );
  assert.equal(cli.status, 2);
  assert.match(cli.stderr, NO_ARGV);
  assert.equal(cli.stdout, "");
});

// Round 5: CodeRabbit's Majors on the round-3 commit.
test("a verdict that names another head blocks (CodeRabbit 4749790344)", () => {
  const stale = data({
    issueComments: [fresh("code-reviewer", HEAD, `clean (head ${OLD})`)],
  });
  assert.equal(checkFreshReview(stale).status, "FAIL");
  const matching = data({
    issueComments: [fresh("code-reviewer", HEAD, `clean (head ${HEAD})`)],
  });
  assert.equal(checkFreshReview(matching).status, "PASS");
});

// Round 6: hidden lines, base sha, CI-finished CodeRabbit, fixes elsewhere.
test("the gate checks both rename paths against base CODEOWNERS", () => {
  const calls = [];
  const owned = "infra/postgres/config.sql";
  for (const file of [
    { filename: PATH, previous_filename: owned },
    { filename: owned, previous_filename: PATH },
  ]) {
    const api = fakeApi(pagesFor({ "pulls/7/files": [file] }), calls);
    assert.equal(runGate(7, { api }).exitCode, EXIT_OWNER_MERGE);
  }
  assert.ok(
    calls.some(({ path }) => path.endsWith(`CODEOWNERS?ref=${BASE_SHA}`))
  );
});

test("the last base rule can grant or clear ownership of an ordinary path", () => {
  for (const [suffix, expected] of [
    ["", "owner-merge"],
    [`\n/${PATH}`, "merge-ok"],
  ]) {
    const api = fakeApi(
      pagesFor({
        "contents/.github/CODEOWNERS": {
          content: Buffer.from(`/apps/ @team${suffix}`).toString("base64"),
        },
      })
    );
    assert.equal(runGate(7, { api }).verdict, expected);
  }
});

test("missing or malformed base CODEOWNERS blocks the gate", () => {
  for (const policy of [null, "", "/infra/ bad", "[invalid @team"]) {
    const pages = pagesFor();
    pages["contents/.github/CODEOWNERS"] =
      policy === null
        ? null
        : { content: Buffer.from(policy).toString("base64") };
    assert.equal(runGate(7, { api: fakeApi(pages) }).verdict, "blocked");
  }
});

test("policy files are read at the base branch's resolved sha", () => {
  const pages = pagesFor();
  const { "branches/dev": _branch, ...withoutBranch } = pages;
  const outcome = runGate(7, { api: fakeApi(withoutBranch) });
  assert.equal(outcome.exitCode, EXIT_FAIL);
  const ci = outcome.results.find((entry) => entry.name === "ci");
  assert.equal(ci.status, "FAIL");
});

test("comment stripping cannot be fooled by a comment split around another", () => {
  // One pass of the regex would remove the inner comment and rebuild `<!--`.
  assert.equal(stripComments("a<!<!-- x -->-- hidden -->b"), "ab");
  assert.equal(stripComments("a<!-<!-- -->- open to the end"), "a");
  assert.equal(stripComments("plain"), "plain");
});

const NAMES_SECURITY_REVIEWER = /security-reviewer/u;

test("risk:high needs the security reviewer named, not any reviewer", () => {
  const head = "a".repeat(40);
  const line = (who) => `Security review: no open findings (${who}, ${head})`;
  assert.equal(
    securityReviewerMissing(line("security-reviewer"), head),
    undefined
  );
  assert.match(
    securityReviewerMissing(line("code-reviewer"), head),
    NAMES_SECURITY_REVIEWER
  );
  assert.match(
    securityReviewerMissing(
      line("security-reviewer").replace(head, "b".repeat(40)),
      head
    ),
    NAMES_SECURITY_REVIEWER
  );
});

test("a cross-family record without its own Reviewer: line does not count", () => {
  const record = parseRecord(
    `**Cross-family review: codex**\nHead: ${"a".repeat(40)}\nVerdict: clean`
  );
  assert.equal(record?.reviewer ?? null, null);
});

test("a reviewer name with no known family never counts as cross-family", () => {
  assert.equal(reviewerFamily("arbitrary-reviewer"), null);
  assert.equal(reviewerFamily("code-reviewer"), "claude");
  assert.equal(reviewerFamily("Security-Reviewer"), "claude");
  assert.equal(reviewerFamily("codex"), "codex");
  assert.equal(reviewerFamily("chatgpt-codex-connector[bot]"), "codex");
  assert.equal(reviewerFamily("notcodex-reviewer"), null);
});

// CodeRabbit retired 10 Dec 2026 (cost): the gate no longer reads it, so a PR
// with no CodeRabbit check run is judged on the remaining checks alone.
const withoutRabbit = (overrides = {}) => {
  const base = pagesFor();
  return {
    ...base,
    [`commits/${HEAD}/check-runs`]: base[`commits/${HEAD}/check-runs`].filter(
      (check) => check.name !== CODERABBIT_RUN.name
    ),
    ...overrides,
  };
};

test("a PR with no CodeRabbit review passes the whole gate and has no coderabbit line", () => {
  const outcome = runGate(7, { api: fakeApi(withoutRabbit()) });
  assert.equal(outcome.exitCode, 0, render(7, outcome));
  assert.equal(
    outcome.results.find((r) => r.name === "coderabbit"),
    undefined
  );
});

test("an unreadable review-gate.json on the base branch changes nothing (no config is read)", () => {
  const api = fakeApi(withoutRabbit());
  const calls = [];
  runGate(7, {
    api: (path, options) => {
      calls.push(path);
      return api(path, options);
    },
  });
  assert.equal(
    calls.some((path) => path.includes("review-gate.json")),
    false
  );
});

test("every check other than CodeRabbit stays as strict", () => {
  const exitOf = (overrides) =>
    runGate(7, { api: fakeApi(withoutRabbit(overrides)) });
  // fresh-review: no review record.
  const noReview = exitOf({ "issues/7/comments": [] });
  assert.equal(noReview.exitCode, EXIT_FAIL);
  assert.equal(
    noReview.results.find((r) => r.name === "fresh-review").status,
    "FAIL"
  );
  // ci: a required check still failing.
  const failing = exitOf({
    [`commits/${HEAD}/check-runs`]: [
      run("Biome Check"),
      { ...run("CI Success"), conclusion: "failure" },
    ],
  });
  assert.equal(failing.exitCode, EXIT_FAIL);
  // owner-paths: enforcement files still stop at owner-merge.
  const owner = exitOf({
    "pulls/7/files": [{ filename: ".husky/pre-push" }],
  });
  assert.equal(owner.exitCode, EXIT_OWNER_MERGE);
  // high-risk: risk:high without the security reviewer still fails.
  const high = exitOf({
    "pulls/7": { ...pagesFor()["pulls/7"], labels: [{ name: "risk:high" }] },
  });
  assert.equal(high.exitCode, EXIT_FAIL);
  assert.equal(high.results.find((r) => r.name === "high-risk").status, "FAIL");
});
