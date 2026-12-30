import assert from "node:assert/strict";
import test from "node:test";
import {
  openRemark,
  smokeProblem,
  staleProblem,
  toolFiles,
} from "./land-ready-checks.mjs";

const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);
const NOW = Date.parse("2026-12-27T12:00:00Z");
const smoke = (conclusion, hour, extra = {}) => ({
  conclusion,
  created_at: `2026-12-27T${hour}:00:00Z`,
  id: hour,
  run_attempt: 1,
  status: "completed",
  ...extra,
});
const jobs = (tests, report = "skipped") => [
  { conclusion: tests, name: "Smoke test staging" },
  { conclusion: tests, name: "Staging journeys" },
  { conclusion: report, name: "Report failed staging deploy" },
];
const problem = (runs, jobsOf = () => jobs("success")) =>
  smokeProblem(runs, NOW, jobsOf);
const comment = (minute, body, extra = {}) => ({
  author_association: "MEMBER",
  body,
  created_at: `2026-12-27T10:${minute}:00Z`,
  html_url: `https://github.com/o/r/pull/1#${minute}`,
  user: { login: "lead", type: "User" },
  ...extra,
});
const record = (heading, verdict, head = HEAD, reviewer = "codex") =>
  `**${heading}**\nReviewer: ${reviewer}\nHead: ${head}\nVerdict: ${verdict}`;
const review = (role, verdict = "clean", head = HEAD) =>
  record("Fresh-context review", verdict, head, role);
const CODE = review("code-reviewer");
const SECURITY = review("security-reviewer");
const codex = (verdict, head = HEAD, how = "completed") =>
  `**Codex read-only review (fresh context)** at \`${head}\` (base \`${OLD}\`)\n\nReview: ${how}; verdict: ${verdict}.`;
const BOTH = [comment("01", CODE), comment("01", SECURITY)];
const remark = (issueComments, openThreads = 0) =>
  openRemark({ head: HEAD, issueComments, openThreads, reviews: [] });

test("smoke: green, or red for less than two hours, lets work through", () => {
  assert.equal(problem([smoke("success", "08")]), "");
  assert.equal(problem([smoke("failure", "11"), smoke("success", "08")]), "");
  // A first run that goes on or was cancelled says nothing.
  const going = [
    smoke(null, "11", { status: "in_progress" }),
    smoke("cancelled", "10"),
    smoke("success", "08"),
  ];
  assert.equal(problem(going), "");
});

test("smoke: the first red run after the last green one counts", () => {
  const long = [
    smoke("failure", "11"),
    smoke("failure", "09"),
    smoke("success", "08"),
  ];
  assert.ok(problem(long).includes("T09:00"));
  // No green run in the list, or no list at all.
  for (const runs of [[smoke("failure", "11")], [], null])
    assert.ok(problem(runs));
});

test("smoke: a run that ended well without testing is not green", () => {
  const runs = [smoke("success", "09"), smoke("success", "08")];
  const deployFailed = (id) =>
    id === "09" ? jobs("skipped", "success") : jobs("success");
  assert.ok(problem(runs, deployFailed).includes("T09:00"));
  const skipped = (id) => jobs(id === "09" ? "skipped" : "success");
  assert.equal(problem(runs, skipped), "");
  // The newest run cannot be read: the older green one does not decide.
  for (const unread of [null, []])
    assert.ok(
      problem(runs, (id) => (id === "09" ? unread : jobs("success"))).includes(
        "could not be read"
      )
    );
});

test("smoke: starting a red run again does not make it green", () => {
  const again = { run_attempt: 2, status: "in_progress" };
  const runs = [smoke(null, "09", again), smoke("success", "08")];
  assert.ok(problem(runs).includes("T09:00"));
});

test("a plain comment that one of the reviewers has not read waits", () => {
  const both = [comment("01", CODE), comment("02", SECURITY)];
  assert.equal(remark(both), "");
  const words = (minute) => comment(minute, "Do not merge this, wait for me");
  assert.ok(remark([...both, words("03")]).includes("#03"));
  assert.equal(remark([words("00"), ...both]), "");
  const between = [comment("01", CODE), words("02"), comment("03", SECURITY)];
  assert.ok(remark(between).includes("#02"));
  // Reviews of an older head have not read it.
  const old = comment("04", review("code-reviewer", "clean", OLD));
  assert.ok(remark([...both, words("03"), old]));
});

test("a review record that is not clean or not readable waits", () => {
  const both = [comment("01", CODE), comment("02", SECURITY)];
  const nameless = CODE.replace("Reviewer: code-reviewer\n", "");
  const short = CODE.replace(HEAD, HEAD.slice(0, 9));
  const blocking = review("api-reviewer", "1 blocking finding");
  for (const body of [nameless, short, blocking])
    assert.ok(remark([...both, comment("03", body)]), body);
  // Also with a later clean one: a person reads that story.
  const repaired = comment("04", review("api-reviewer"));
  assert.ok(remark([...both, comment("03", blocking), repaired]));
  assert.equal(remark([...both, repaired]), "");
});

test("strangers and bots do not hold a PR, an unfinished Codex run neither", () => {
  const stranger = { author_association: "NONE" };
  assert.equal(
    remark([
      ...BOTH,
      comment("02", "stop", stranger),
      comment("03", codex("approve")),
      comment("04", codex("changes_requested", HEAD, "incomplete")),
      comment("05", codex("changes_requested", OLD)),
    ]),
    ""
  );
});

test("what the factory's App posted counts as well", () => {
  const app = {
    author_association: "NONE",
    user: { login: "barrels-factory[bot]", type: "Bot" },
  };
  const post = (body, extra = app) =>
    remark([...BOTH, comment("02", body, extra)]);
  assert.ok(post(codex("changes_requested")).includes("Codex"));
  assert.equal(post(codex("approve")), "");
  assert.ok(post(review("code-reviewer", "blocking findings")));
  assert.ok(post("Do not merge."));
  // It is no reviewer.
  assert.ok(remark([comment("01", CODE), comment("02", SECURITY, app)]));
  const stranger = { user: { login: "other[bot]", type: "Bot" } };
  assert.equal(post(codex("changes_requested"), { ...app, ...stranger }), "");
});

test("two reviews in one comment, or a copied objection, wait", () => {
  const blocked = review("code-reviewer", "blocking findings");
  const both = comment("03", `${blocked}\n\n${SECURITY}`);
  assert.ok(remark([...BOTH, both]).includes("#03"));
  const copy = blocked.replaceAll(/^/gmu, "> ");
  // An old blocking record that is quoted under the words, or half in a fence.
  const old = review("code-reviewer", "blocking findings", OLD);
  for (const body of [
    copy,
    `${old.replaceAll(/^/gmu, "> ")}\n\nStill broken, do not merge`,
    `**Fresh-context review**\n\`\`\`\n${blocked}\n\`\`\``,
  ])
    assert.ok(remark([...BOTH, comment("03", body)]).includes("#03"), body);
});

test("an old comment that was edited after the reviews waits", () => {
  const edited = { updated_at: "2026-12-27T10:05:00Z" };
  const old = comment("00", "Wait, this is broken", edited);
  assert.ok(remark([old, ...BOTH]).includes("#00"));
});

test("Codex or a cross-family review that is not clean waits", () => {
  const refused = comment("02", codex("changes_requested"));
  assert.ok(remark([...BOTH, refused]).includes("Codex"));
  const cross = record("Cross-family review: codex", "blocking finding");
  assert.ok(remark([...BOTH, comment("02", cross)]));
  const repaired = record("Cross-family review: codex", "clean");
  assert.equal(remark([...BOTH, comment("03", repaired)]), "");
});

test("an objection before the approvals waits until its writer clears it", () => {
  const cross = (verdict) => record("Cross-family review: codex", verdict);
  const refused = comment("00", cross("blocking finding"));
  assert.ok(remark([refused, ...BOTH]).includes("codex is not clean"));
  assert.equal(remark([refused, ...BOTH, comment("02", cross("clean"))]), "");
  // About an older head it no longer counts.
  const old = record("Cross-family review: codex", "blocking finding", OLD);
  assert.equal(remark([comment("00", old), ...BOTH]), "");
});

test("a reply in a resolved conversation after the reviews waits", () => {
  const data = { head: HEAD, issueComments: BOTH, openThreads: 0, reviews: [] };
  const reply = (minute) => [comment(minute, "still broken")];
  assert.ok(openRemark({ ...data, reviewComments: reply("03") }));
  assert.equal(openRemark({ ...data, reviewComments: reply("00") }), "");
});

test("an inline conversation waits until somebody resolves it", () => {
  assert.ok(remark(BOTH, 1).includes("1 inline"));
  assert.equal(remark(BOTH, 0), "");
  assert.ok(remark(BOTH, null), "a number that could not be read");
});

test("a quoted review with an objection below it waits", () => {
  const quoted = CODE.replaceAll(/^/gmu, "> ");
  const body = `${quoted}\n\nThis is still broken`;
  assert.ok(remark([...BOTH, comment("03", body)]).includes("#03"));
});

test("the landing tools are found by their imports", () => {
  const files = toolFiles();
  for (const path of [
    "scripts/agents/land.mjs",
    "scripts/agents/gh-as-app",
    "scripts/agents/review-gate.mjs",
    "scripts/ci/ui-smoke/plan.mjs",
    "scripts/guardrails/risk-tier.mjs",
    "scripts/lib/queue-ejection.mjs",
  ])
    assert.ok(files.has(path), path);
});

test("a checkout with other tools than dev, or an unreadable one, stops", () => {
  const git =
    (diff, fetch = 0) =>
    (_command, args) =>
      args[0] === "fetch" ? { status: fetch } : { status: 0, stdout: diff };
  const files = new Set(["scripts/agents/land.mjs"]);
  assert.equal(staleProblem(files, { spawn: git("") }), "");
  const old = git("scripts/agents/land.mjs\n");
  assert.ok(staleProblem(files, { spawn: old }).includes("land.mjs"));
  assert.ok(staleProblem(files, { spawn: git("", 1) }));
});
