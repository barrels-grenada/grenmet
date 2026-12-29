import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { GRENMET_REPO } from "../lib/repo.mjs";
import { DIFF_TOO_LARGE_STATUS, NO_REVIEW_STATUS } from "./codex-review.mjs";
import { publishReviewStatus } from "./github-app-status.mjs";
import { createReviewReceipt } from "./review-receipt.mjs";
import {
  advisoryReviewCacheKey,
  advisoryReviewCachePath,
  alertSharedFailures,
  assertReviewStatusApp,
  branchSyncConflictsPath,
  CONTEXTS,
  ciBlockers,
  dependencyFirst,
  eligible,
  MAX_TRUSTED_INSTRUCTIONS,
  ownerMergeRequired,
  processPull,
  processQueue,
  publishReviewStatusThroughApp,
  readAdvisoryReviewCache,
  readBranchSyncConflicts,
  readSettled,
  requiredChecks,
  reviewHold,
  reviewPaths,
  reviewStatusAppLogin,
  reviewStatusIntegrationId,
  run,
  safeCheckName,
  securityRequired,
  securityReviewExcerpt,
  services,
  settledPath,
  statusDescription,
  statusMatches,
  strictStatusChecksRequired,
  trustedReviewInstructions,
  writeAdvisoryReviewCache,
  writeBranchSyncConflicts,
  writeSettled,
} from "./review-worker.mjs";

const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const REPO = { full_name: GRENMET_REPO };
const PR = {
  number: 588,
  state: "open",
  draft: false,
  changed_files: 1,
  head: { sha: HEAD, ref: "factory/example", repo: REPO },
  base: { sha: BASE, ref: "dev", repo: REPO },
  labels: [],
};
const ADVISORY_SETTLED_FILE = /advisory\.json$/u;
const CI = ["CI Success", "Build Web Apps"];
const ADVISORY_MERGE_CONFLICT = /cannot be combined/u;
const NO_REVIEW_REASON = /gave no usable review/u;
const UNTIL_NEW_HEAD = /until the head changes/u;
const BASE_QUERY = /base=([^&]+)/u;
const PIN_REVIEW_CONTEXTS = /pin both review status contexts/u;
const ONE_REVIEW_APP = /one GitHub App/u;
const STATUS_APP_MISMATCH = /does not match the Protect dev ruleset/u;
const INCOMPLETE_FILE_LIST = /complete pull request file list/u;
const FILE_LIST_HEAD_MISMATCH = /file list does not match the pinned head/u;
const APP_IDENTITY_UNAVAILABLE =
  /Could not establish the configured GitHub App identity/u;
const CHECKS = CI.map((name) => ({
  name,
  status: "COMPLETED",
  conclusion: "SUCCESS",
}));
const CLEAN = {
  status: "completed",
  verdict: "approve",
  summary: "Reviewed the full diff.",
  findings: [],
};

function fake({
  files = ["docs/example.md"],
  pinnedFiles = files,
  code = 0,
  result = CLEAN,
  checks = CHECKS,
  changedFiles = files.length,
  changed = false,
  baseTip = BASE,
  mergeBase = BASE,
  labels = [],
  labelsAfterPull = Number.POSITIVE_INFINITY,
  labelsAfter = [],
  baseFiles = [],
  baseFilesAfterReview,
  updateResult = { updated: true },
  pull = {},
} = {}) {
  const calls = [];
  const statuses = [];
  let pulls = 0;
  const api = {
    login: () => "review-status-app[bot]",
    pull: () => {
      pulls++;
      return {
        ...PR,
        ...pull,
        changed_files: changedFiles,
        labels: pulls >= labelsAfterPull ? labelsAfter : labels,
        base: {
          ...PR.base,
          sha: changed && pulls > 1 ? "c".repeat(40) : baseTip,
        },
      };
    },
    files: () => ({ count: files.length, paths: files }),
    diffFiles: () => pinnedFiles,
    checks: () => checks,
    statuses: () => statuses,
    claim: () => {
      calls.push("claim");
      return { claimed: true };
    },
    release: () => {
      calls.push("release");
      return { released: true };
    },
    prepare: () => mergeBase,
    baseChanges: (_mergeBase, currentBase) =>
      currentBase !== baseTip && baseFilesAfterReview !== undefined
        ? baseFilesAfterReview
        : baseFiles,
    updateBranch: (number) => {
      calls.push(`update:${number}`);
      return updateResult;
    },
    review: (number, kind, info) => {
      assert.equal(number, PR.number);
      calls.push(`review:${kind}`);
      return { code, receipt: createReviewReceipt(info, result) };
    },
    publish: (head, context, state, description) => {
      assert.equal(head, HEAD);
      calls.push(`publish:${context}:${state}`);
      statuses.unshift({
        context,
        state,
        description,
        creator: { login: "review-status-app[bot]" },
      });
    },
    merge: (number, head) => {
      assert.equal(number, 588);
      assert.equal(head, HEAD);
      calls.push("merge");
    },
  };
  return { api, calls, statuses };
}

test("only same-repository open dev PRs are eligible; drafts require explicit selection", () => {
  assert.equal(eligible(PR), true);
  for (const pr of [
    { ...PR, draft: true },
    { ...PR, state: "closed" },
    { ...PR, base: { ...PR.base, ref: "staging" } },
    { ...PR, head: { ...PR.head, repo: { full_name: "external/grenmet" } } },
  ])
    assert.equal(eligible(pr), false);
  assert.equal(eligible({ ...PR, draft: true }, true), true);
  for (const base of ["staging", "main"]) {
    const promoted = { ...PR, base: { ...PR.base, ref: base } };
    assert.equal(eligible(promoted), false);
    assert.equal(eligible(promoted, false, true), true);
  }
});

test("CI is judged by the newest run of each check (#3522)", () => {
  const run = (name, conclusion, startedAt, status = "COMPLETED") => ({
    conclusion,
    name,
    startedAt,
    status,
  });
  const other = run("Build Web Apps", "SUCCESS", "2026-12-11T08:00:00Z");
  const old = "2026-12-11T08:00:00Z";
  const recent = "2026-12-11T08:05:00Z";
  // old failure or cancelled run + newer success = green, in either list order
  for (const first of ["FAILURE", "CANCELLED"]) {
    assert.deepEqual(
      ciBlockers(
        [
          run("CI Success", first, old),
          run("CI Success", "SUCCESS", recent),
          other,
        ],
        CI
      ),
      []
    );
    assert.deepEqual(
      ciBlockers(
        [
          run("CI Success", "SUCCESS", recent),
          run("CI Success", first, old),
          other,
        ],
        CI
      ),
      []
    );
  }
  // old success + newer failure = blocked
  assert.deepEqual(
    ciBlockers(
      [
        run("CI Success", "SUCCESS", old),
        run("CI Success", "FAILURE", recent),
        other,
      ],
      CI
    ),
    ["CI Success"]
  );
  // a newer run still going = wait
  assert.deepEqual(
    ciBlockers(
      [
        run("CI Success", "SUCCESS", old),
        run("CI Success", null, recent, "IN_PROGRESS"),
        other,
      ],
      CI
    ),
    ["CI Success"]
  );
});

test("a newer queued run waits and another workflow's success hides nothing (#3522)", () => {
  const done = {
    conclusion: "SUCCESS",
    name: "CI Success",
    startedAt: "2026-12-11T08:00:00Z",
    status: "COMPLETED",
  };
  const queued = {
    conclusion: null,
    name: "CI Success",
    startedAt: "0001-01-01T00:00:00Z",
    status: "QUEUED",
  };
  const other = { ...done, name: "Build Web Apps" };
  assert.deepEqual(ciBlockers([done, queued, other], CI), ["CI Success"]);
  assert.deepEqual(ciBlockers([queued, done, other], CI), ["CI Success"]);
  const failedInA = {
    ...done,
    conclusion: "FAILURE",
    workflowName: "A",
  };
  const passedInB = {
    ...done,
    startedAt: "2026-12-11T08:05:00Z",
    workflowName: "B",
  };
  assert.deepEqual(ciBlockers([failedInA, passedInB, other], CI), [
    "CI Success",
  ]);
});

test("missing, pending, failed or skipped required CI blocks review", () => {
  for (const checks of [
    [],
    [{ name: "CI Success", status: "IN_PROGRESS" }],
    CHECKS.map((check) => ({ ...check, conclusion: "FAILURE" })),
    CHECKS.map((check) => ({ ...check, conclusion: "SKIPPED" })),
  ])
    assert.ok(ciBlockers(checks, CI).length);
  assert.deepEqual(ciBlockers(CHECKS, CI), []);
  const { api, calls } = fake({ checks: [] });
  assert.equal(processPull(588, {}, api, CI).outcome, "waiting");
  assert.deepEqual(calls, []);
});

test("advisory mode reviews unlabelled PRs with pending CI while behind and never mutates branches or statuses", () => {
  const { api, calls } = fake({
    checks: [
      { name: CI[0], status: "IN_PROGRESS" },
      { name: CI[1], status: "COMPLETED", conclusion: "FAILURE" },
    ],
    baseTip: "c".repeat(40),
    baseFiles: ["docs/example.md"],
  });
  api.login = () => {
    throw new Error("advisory must not verify or mint App status identity");
  };
  api.statuses = () => {
    throw new Error("advisory must not read statuses");
  };
  api.publish = () => {
    throw new Error("advisory must not publish statuses");
  };
  api.updateBranch = () => {
    throw new Error("advisory must not sync branches");
  };
  api.merge = () => {
    throw new Error("advisory must never merge");
  };

  assert.equal(
    processPull(588, { advisory: true, merge: true }, api, CI).outcome,
    "reviewed"
  );
  assert.ok(calls.includes("review:code"));
  assert.ok(!calls.some((call) => call.startsWith("update:")));
  assert.ok(!calls.includes("merge"));
});

test("advisory mode lists unlabelled same-repository PRs and avoids ruleset requirements", () => {
  const queries = [];
  const service = services("/worker", (_name, args) => {
    assert.equal(args[0], "api");
    queries.push(args.at(-1));
    return { status: 0, stdout: JSON.stringify([[{ ...PR, labels: [] }]]) };
  });
  assert.deepEqual(service.list({ advisory: true }), [588]);
  assert.deepEqual(
    new Set(queries.slice(0, 3).map((query) => query.match(BASE_QUERY)?.[1])),
    new Set(["dev", "staging", "main"])
  );
  assert.deepEqual(service.list(), []);
  assert.deepEqual(requiredChecks("/missing", true), []);
  assert.equal(strictStatusChecksRequired("/missing", true), false);
  assert.equal(
    run(["--once", "--advisory"], "/missing", {
      list: ({ advisory }) => {
        assert.equal(advisory, true);
        return [];
      },
    }),
    0
  );
});

test("advisory cache lets a completed first PR yield to the next unreviewed PR", () => {
  const { api, reviewed } = queueApi();
  const cache = new Map([
    [
      advisoryReviewCacheKey(1, headOf(1), "code"),
      {
        status: "completed",
        verdict: "approve",
        completedAt: new Date().toISOString(),
      },
    ],
  ]);
  const errors = processQueue(
    [1, 2],
    { advisory: true, advisoryReviewCache: cache },
    api,
    [],
    () => undefined
  );
  assert.equal(errors, 0);
  assert.deepEqual(reviewed, ["2:code"]);
});

test("advisory cache records a completed changes-requested verdict", () => {
  const { api, reviewed } = queueApi({ code: 1 });
  const cache = new Map();
  api.review = (number, kind, info) => {
    reviewed.push(`${number}:${kind}`);
    return {
      code: 1,
      receipt: createReviewReceipt(info, {
        ...CLEAN,
        verdict: "changes_requested",
      }),
    };
  };
  assert.equal(
    processPull(1, { advisory: true, advisoryReviewCache: cache }, api, [])
      .outcome,
    "reviewed"
  );
  assert.equal(
    cache.get(advisoryReviewCacheKey(1, headOf(1), "code")).verdict,
    "changes_requested"
  );
});

test("failed advisory reviews are not cached, and explicit retry bypasses completed cache", () => {
  const failed = queueApi();
  const failedCache = new Map();
  failed.api.review = (_number, _kind, info) => ({
    code: 1,
    receipt: createReviewReceipt(info, { ...CLEAN, status: "incomplete" }),
  });
  assert.throws(() =>
    processPull(
      1,
      { advisory: true, advisoryReviewCache: failedCache },
      failed.api,
      []
    )
  );
  assert.equal(failedCache.size, 0);

  const retried = queueApi();
  const retryCache = new Map([
    [
      advisoryReviewCacheKey(1, headOf(1), "code"),
      {
        status: "completed",
        verdict: "approve",
        completedAt: new Date().toISOString(),
      },
    ],
  ]);
  processPull(
    1,
    { advisory: true, retry: true, advisoryReviewCache: retryCache },
    retried.api,
    []
  );
  assert.deepEqual(retried.reviewed, ["1:code"]);

  const changedHead = queueApi({ headShas: { 1: "c".repeat(40) } });
  processPull(
    1,
    { advisory: true, advisoryReviewCache: retryCache },
    changedHead.api,
    []
  );
  assert.deepEqual(changedHead.reviewed, ["1:code"]);
});

test("advisory cache persists a completed code review even when the security review fails", () => {
  const { api } = fake({ files: [".github/workflows/check.yml"] });
  const cache = new Map();
  let persisted = false;
  api.review = (_number, kind, info) => ({
    code: kind === "security" ? 1 : 0,
    receipt: createReviewReceipt(
      info,
      kind === "security" ? { ...CLEAN, status: "incomplete" } : CLEAN
    ),
  });
  assert.throws(() =>
    processPull(
      588,
      {
        advisory: true,
        advisoryReviewCache: cache,
        persistAdvisoryReviewCache: () => {
          persisted = true;
        },
      },
      api,
      []
    )
  );
  // The completed code review is written at once, so the failed security
  // review cannot lose it.
  assert.equal(persisted, true);
  assert.equal(cache.has(advisoryReviewCacheKey(588, HEAD, "code")), true);
});

test("advisory cache is private, atomic, and stored in git metadata", () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const path = advisoryReviewCachePath(root, (_command, _args) => ({
    status: 0,
    stdout: ".git\n",
  }));
  assert.ok(path.includes("agent-review-state"));
  const directory = mkdtempSync(join(tmpdir(), "advisory-cache-"));
  const cachePath = join(directory, "private", "cache.json");
  const cache = new Map([
    [
      advisoryReviewCacheKey(588, HEAD, "code"),
      {
        status: "completed",
        verdict: "approve",
        completedAt: new Date().toISOString(),
      },
    ],
  ]);
  try {
    writeAdvisoryReviewCache(cachePath, cache);
    assert.equal(readAdvisoryReviewCache(cachePath).size, 1);
    chmodSync(cachePath, 0o644);
    assert.throws(() => readAdvisoryReviewCache(cachePath), Error);
    chmodSync(cachePath, 0o600);
    chmodSync(join(directory, "private"), 0o755);
    assert.throws(() => readAdvisoryReviewCache(cachePath), Error);
    chmodSync(join(directory, "private"), 0o700);
    assert.equal(statSync(cachePath).mode.toString(8).slice(-3), "600");
    assert.equal(
      statSync(join(directory, "private")).mode.toString(8).slice(-3),
      "700"
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("CLI refuses to combine advisory mode with merge mode", () => {
  assert.throws(
    () => run(["--once", "--advisory", "--merge"], "/missing"),
    ADVISORY_MERGE_CONFLICT
  );
});

test("the worker reads either strict branch policy without assuming live rules", () => {
  const root = mkdtempSync(join(tmpdir(), "review-policy-"));
  const directory = join(root, "infra/github");
  mkdirSync(directory, { recursive: true });
  try {
    for (const strict of [true, false]) {
      writeFileSync(
        join(directory, "rulesets.json"),
        JSON.stringify([
          {
            name: "Protect dev",
            rules: [
              {
                type: "required_status_checks",
                parameters: {
                  strict_required_status_checks_policy: strict,
                  required_status_checks: [],
                },
              },
            ],
          },
        ])
      );
      assert.equal(strictStatusChecksRequired(root), strict);
      assert.equal(strictStatusChecksRequired(root, true), false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("review statuses require both contexts pinned to the same GitHub App", () => {
  const checks = [
    { context: CONTEXTS.code, integration_id: 42 },
    { context: CONTEXTS.security, integration_id: 42 },
  ];
  assert.equal(reviewStatusIntegrationId(checks), 42);
  assert.throws(
    () =>
      reviewStatusIntegrationId([
        { ...checks[0] },
        { context: CONTEXTS.security },
      ]),
    PIN_REVIEW_CONTEXTS
  );
  assert.throws(
    () =>
      reviewStatusIntegrationId([
        { ...checks[0] },
        { ...checks[1], integration_id: 43 },
      ]),
    ONE_REVIEW_APP
  );
});

test("review statuses trust the bot login returned by the pinned GitHub App", () => {
  const root = mkdtempSync(join(tmpdir(), "review-status-login-root-"));
  const snapshotDir = join(root, "infra", "github");
  mkdirSync(snapshotDir, { recursive: true });
  writeFileSync(
    join(snapshotDir, "rulesets.json"),
    JSON.stringify([
      {
        name: "Protect dev",
        rules: [
          {
            type: "required_status_checks",
            parameters: {
              required_status_checks: [
                { context: CONTEXTS.code, integration_id: 42 },
                { context: CONTEXTS.security, integration_id: 42 },
              ],
            },
          },
        ],
      },
    ])
  );
  const env = { GRENMET_REVIEW_STATUS_APP_ID: "42", GH_TOKEN: "user-token" };
  let invocation;
  try {
    assert.equal(
      reviewStatusAppLogin(
        root,
        (command, args, options) => {
          invocation = { command, args, options };
          return { status: 0, stdout: "grenmet-review-status[bot]\n" };
        },
        env
      ),
      "grenmet-review-status[bot]"
    );
    assert.equal(invocation.command, process.execPath);
    assert.ok(
      invocation.args[0].endsWith("scripts/agents/github-app-status.mjs")
    );
    assert.deepEqual(JSON.parse(invocation.options.input), {
      action: "identity",
      expectedAppId: "42",
      repoRoot: root,
    });
    assert.equal(invocation.options.env.GH_TOKEN, undefined);
    assert.throws(
      () =>
        reviewStatusAppLogin(
          root,
          () => ({ status: 0, stdout: "human-user\n" }),
          env
        ),
      APP_IDENTITY_UNAVAILABLE
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("status publishing passes its serialized payload through the App contract", async () => {
  const parent = mkdtempSync(join(tmpdir(), "review-status-root-"));
  const root = join(parent, "repo");
  const privateKeyPath = join(parent, "review-status-app.pem");
  mkdirSync(root);
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  writeFileSync(
    privateKeyPath,
    pair.privateKey.export({ format: "pem", type: "pkcs8" }),
    { mode: 0o600 }
  );
  chmodSync(privateKeyPath, 0o600);
  const snapshotDir = join(root, "infra", "github");
  mkdirSync(snapshotDir, { recursive: true });
  writeFileSync(
    join(snapshotDir, "rulesets.json"),
    JSON.stringify([
      {
        name: "Protect dev",
        rules: [
          {
            type: "required_status_checks",
            parameters: {
              required_status_checks: [
                { context: CONTEXTS.code, integration_id: 42 },
                { context: CONTEXTS.security, integration_id: 42 },
              ],
            },
          },
        ],
      },
    ])
  );
  const env = {
    GRENMET_REVIEW_STATUS_APP_ID: "42",
    GRENMET_REVIEW_STATUS_INSTALLATION_ID: "7",
    GRENMET_REVIEW_STATUS_APP_PRIVATE_KEY_FILE: privateKeyPath,
    GH_TOKEN: "human-token",
    GITHUB_TOKEN: "workflow-token",
    GH_ENTERPRISE_TOKEN: "enterprise-token",
    PATH: "/usr/bin",
  };
  const status = {
    head: "a".repeat(40),
    context: CONTEXTS.code,
    state: "success",
    description: "base=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb;scope=code",
    number: 588,
  };
  let invocation;
  try {
    assert.equal(assertReviewStatusApp(root, env), 42);
    publishReviewStatusThroughApp(
      root,
      status,
      (command, args, options) => {
        invocation = { command, args, options };
        return { status: 0, stdout: "" };
      },
      env
    );
    assert.equal(invocation.command, process.execPath);
    assert.ok(
      invocation.args[0].endsWith("scripts/agents/github-app-status.mjs")
    );
    assert.equal(invocation.options.env.GH_TOKEN, undefined);
    assert.equal(invocation.options.env.GITHUB_TOKEN, undefined);
    assert.equal(invocation.options.env.GH_ENTERPRISE_TOKEN, undefined);
    const payload = JSON.parse(invocation.options.input);
    assert.deepEqual(payload, {
      action: "publish",
      status,
      expectedAppId: "42",
      repoRoot: root,
    });
    const calls = [];
    await publishReviewStatus({
      ...payload,
      env,
      fetchImpl: (url, options) => {
        calls.push({ url, options });
        if (url.endsWith("/app/installations/7/access_tokens")) {
          return Promise.resolve({
            ok: true,
            status: 201,
            json: async () => ({
              token: "status-token",
              expires_at: new Date(Date.now() + 60 * 60_000).toISOString(),
              permissions: { statuses: "write" },
            }),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 201,
          json: async () => ({ state: "success" }),
        });
      },
    });
    assert.equal(calls.length, 2);
    assert.ok(calls[1].url.endsWith(`/statuses/${status.head}`));
    assert.deepEqual(JSON.parse(calls[1].options.body), {
      context: status.context,
      description: status.description,
      state: status.state,
      target_url: `https://github.com/${GRENMET_REPO}/pull/588`,
    });
    assert.throws(
      () =>
        publishReviewStatusThroughApp(root, status, () => ({ status: 0 }), {
          ...env,
          GRENMET_REVIEW_STATUS_APP_ID: "43",
        }),
      STATUS_APP_MISMATCH
    );
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("PR listing paginates beyond 30 and filters drafts and labels", () => {
  const candidate = (number) => ({
    number,
    draft: false,
    created_at: new Date(Date.UTC(2026, 0, number)).toISOString(),
    labels: [{ name: "factory-review" }],
    head: { sha: number.toString(16).padStart(40, "0") },
  });
  const pages = [
    Array.from({ length: 30 }, (_, index) => candidate(index + 1)).concat([
      { ...candidate(31), draft: true },
      { ...candidate(32), labels: [{ name: "documentation" }] },
    ]),
    [candidate(33)],
  ];
  const calls = [];
  const api = services("/repo", (name, args) => {
    calls.push({ name, args });
    if (name === "gh") return { status: 0, stdout: JSON.stringify(pages) };
    if (name === "git" && args[0] === "fetch") return { status: 0, stdout: "" };
    if (name === "git" && args[0] === "merge-base")
      return { status: 1, stdout: "" };
    throw new Error(`Unexpected command: ${name} ${args.join(" ")}`);
  });
  assert.deepEqual(
    api.list(),
    Array.from({ length: 30 }, (_, i) => i + 1).concat(33)
  );
  const listCall = calls.find((call) => call.name === "gh");
  assert.ok(listCall.args.includes("--paginate"));
  assert.ok(listCall.args.includes("--slurp"));
  assert.ok(
    listCall.args.includes(
      `repos/${GRENMET_REPO}/pulls?state=open&base=dev&per_page=100`
    )
  );
});

test("worker file lookup rejects malformed entries before path classification", () => {
  for (const file of [
    { previous_filename: "hidden-owner-file" },
    { filename: "docs/new.md", previous_filename: 42 },
    { filename: "docs/new.md", status: "renamed" },
  ]) {
    const api = services("/repo", (name) => {
      if (name === "gh") return { status: 0, stdout: JSON.stringify([[file]]) };
      throw new Error(`Unexpected command: ${name}`);
    });
    assert.throws(() => api.files(588), INCOMPLETE_FILE_LIST);
  }
});

test("ordinary work gets one independent review and can merge the pinned head", () => {
  const { api, calls } = fake();
  assert.equal(processPull(588, { merge: true }, api, CI).outcome, "merged");
  assert.equal(calls.filter((call) => call.startsWith("review:")).length, 1);
  assert.ok(calls.includes("merge"));
  assert.equal(calls.at(-1), "release");
});

test("owner-only files are reviewed but never auto-merged", () => {
  for (const file of [
    ".claude/hooks/example.mjs",
    ".claude/settings.json",
    ".claude/agents/code-reviewer.md",
    ".codex/config.toml",
    ".agents/skills/example/SKILL.md",
    ".github/workflows/ci.yml",
    ".github/CODEOWNERS",
    "apps/example/AGENTS.md",
    "scripts/guardrails/example.mjs",
    "scripts/verification/changed.mjs",
    "package.json",
    "docs/agents/routines.md",
    "apps/api/fastapi/src/auth/permissions.py",
    "infra/github/rulesets.json",
  ])
    assert.equal(ownerMergeRequired([file]), true, file);
  // Paths the old private list missed (#3715): the hook's list is the source.
  for (const file of [
    "scripts/agents/review-worker.mjs",
    "infra/backups/restore.sh",
    "pnpm-lock.yaml",
  ])
    assert.equal(ownerMergeRequired([file]), true, file);
  assert.equal(ownerMergeRequired(["apps/web/account/page.tsx"]), false);
  assert.equal(ownerMergeRequired(["README.md"]), false);

  const { api, calls } = fake({ files: ["infra/github/rulesets.json"] });
  const result = processPull(588, { merge: true }, api, CI);
  assert.equal(result.outcome, "reviewed");
  assert.ok(result.reason.includes("owner-only files"));
  assert.ok(calls.includes("review:security"));
  assert.ok(!calls.includes("merge"));
});

test("an incomplete GitHub file list cannot be reviewed or merged", () => {
  const { api, calls } = fake({ changedFiles: 3001 });
  assert.throws(
    () => processPull(588, { merge: true }, api, CI),
    INCOMPLETE_FILE_LIST
  );
  assert.equal(calls.filter((call) => call.startsWith("review:")).length, 0);
  assert.ok(!calls.includes("merge"));
});

test("a file list read from a different PR head cannot be reviewed or merged", () => {
  const { api, calls } = fake({
    files: ["docs/ordinary.md"],
    pinnedFiles: ["infra/github/rulesets.json"],
  });
  assert.throws(
    () => processPull(588, { merge: true }, api, CI),
    FILE_LIST_HEAD_MISMATCH
  );
  assert.equal(calls.filter((call) => call.startsWith("review:")).length, 0);
  assert.ok(!calls.includes("merge"));
});

test("factory controls and high-risk application changes require a security review", () => {
  for (const file of [
    ".claude/hooks/example.mjs",
    "AGENTS.md",
    "scripts/agents/worker.mjs",
    "scripts/ci/ai-review.mjs",
    "scripts/production/deploy.py",
    "docs/agents/workflow.md",
    "docs/agents/routing.json",
    "apps/api/fastapi/src/auth/service.py",
  ]) {
    assert.equal(securityRequired([file]), true);
  }
  const { api, calls } = fake({ files: ["scripts/agents/worker.mjs"] });
  processPull(588, { merge: true }, api, CI);
  assert.ok(calls.includes("review:code"));
  assert.ok(calls.includes("review:security"));
});

test("the risk:high label forces a security review even on ordinary paths", () => {
  const { api, calls } = fake({ labels: [{ name: "risk:high" }] });
  processPull(588, {}, api, CI);
  assert.ok(calls.includes("review:security"));
});

test("a risk:high label added during code review triggers the security review", () => {
  const { api, calls } = fake({
    labelsAfterPull: 2,
    labelsAfter: [{ name: "risk:high" }],
  });
  processPull(588, {}, api, CI);
  assert.ok(calls.includes("review:security"));
});

test("a risk:high label added after the security decision prevents merge", () => {
  const { api, calls } = fake({
    labelsAfterPull: 4,
    labelsAfter: [{ name: "risk:high" }],
  });
  assert.throws(() => processPull(588, { merge: true }, api, CI));
  assert.ok(!calls.includes("merge"));
  assert.ok(!calls.includes("review:security"));
});

test("review context uses trusted worker instructions rather than PR files", () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const instructions = trustedReviewInstructions(root, "code-reviewer", [
    ".claude/agents/code-reviewer.md",
    "scripts/agents/review-worker.mjs",
  ]);
  assert.ok(
    instructions.includes("Canonical instructions for every coding agent")
  );
  assert.ok(instructions.includes("Fresh-context code reviewer"));
  assert.ok(instructions.includes("blast-radius table"));
  assert.ok(instructions.includes("same-named files in the PR"));
});

test("renaming a sensitive file cannot erase the security-review requirement", () => {
  const files = reviewPaths([
    {
      filename: "docs/example.md",
      previous_filename: "apps/api/fastapi/src/auth/service.py",
    },
  ]);
  assert.deepEqual(files, [
    "docs/example.md",
    "apps/api/fastapi/src/auth/service.py",
  ]);
  assert.equal(securityRequired(files), true);
});

test("branch-conflict state is kept beside review receipts in Git metadata", () => {
  const root = mkdtempSync(join(tmpdir(), "review-branch-conflict-path-"));
  try {
    assert.equal(
      branchSyncConflictsPath(root, () => ({ status: 0, stdout: ".git\n" })),
      join(root, ".git", "agent-branch-sync-conflicts.json")
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("review failure, incompletion, missing receipt or strict base advance cannot approve or merge", () => {
  for (const options of [
    { code: 1 },
    { result: { ...CLEAN, status: "incomplete" } },
    { result: { ...CLEAN, verdict: "changes_requested" } },
    { changed: true },
  ]) {
    const { api, calls, statuses } = fake(options);
    assert.throws(() => processPull(588, { merge: true }, api, CI));
    assert.ok(!calls.includes("merge"));
    assert.equal(statuses[0].state, "failure");
    assert.equal(calls.at(-1), "release");
  }
});

test("disjoint dev advances preserve review scope and allow merge when strict checks are off", () => {
  const { api, calls, statuses } = fake({
    baseTip: "c".repeat(40),
    mergeBase: BASE,
    baseFiles: ["apps/web/gms/page.tsx"],
  });
  assert.equal(
    processPull(588, { merge: true, strictStatusChecks: false }, api, CI)
      .outcome,
    "merged"
  );
  assert.ok(calls.includes("merge"));
  assert.ok(
    statuses.some(
      (status) =>
        status.context === CONTEXTS.code &&
        status.description === `base=${BASE};scope=code`
    )
  );
});

test("overlapping dev changes sync the PR and wait for new CI", () => {
  const { api, calls } = fake({
    baseTip: "c".repeat(40),
    mergeBase: BASE,
    baseFiles: ["docs/example.md"],
  });
  const result = processPull(
    588,
    { merge: true, strictStatusChecks: false },
    api,
    CI
  );
  assert.equal(result.outcome, "waiting");
  assert.ok(result.reason.includes("updated from dev"));
  assert.ok(calls.includes("update:588"));
  assert.ok(!calls.some((call) => call.startsWith("review:")));
});

test("overlap conflict waits for conflict resolution without review", () => {
  const { api, calls } = fake({
    baseTip: "c".repeat(40),
    mergeBase: BASE,
    baseFiles: ["docs/example.md"],
    updateResult: { updated: false, conflict: true },
  });
  const result = processPull(
    588,
    { merge: true, strictStatusChecks: false },
    api,
    CI
  );
  assert.equal(result.outcome, "waiting");
  assert.ok(result.reason.includes("conflicts"));
  assert.ok(!calls.some((call) => call.startsWith("review:")));
});

test("strict branch protection syncs stale PRs before review", () => {
  const { api, calls } = fake({ baseTip: "c".repeat(40), mergeBase: BASE });
  const result = processPull(588, { merge: true }, api, CI);
  assert.equal(result.outcome, "waiting");
  assert.ok(calls.includes("update:588"));
  assert.ok(!calls.some((call) => call.startsWith("review:")));
});

test("a disjoint dev advance during review does not invalidate the exact PR diff", () => {
  const { api, calls } = fake({ changed: true });
  assert.equal(
    processPull(588, { strictStatusChecks: false }, api, CI).outcome,
    "reviewed"
  );
  assert.ok(calls.includes("publish:Factory review:success"));
});

test("a newly overlapping dev change during review prevents approval", () => {
  const { api, calls, statuses } = fake({
    changed: true,
    baseFilesAfterReview: ["docs/example.md"],
  });
  assert.throws(() => processPull(588, { strictStatusChecks: false }, api, CI));
  assert.ok(!calls.includes("merge"));
  assert.equal(statuses[0].state, "failure");
});

test("unintegrated base, another owner's claim and dry-run make no model calls", () => {
  const { api, calls } = fake();
  assert.equal(processPull(588, { dryRun: true }, api, CI).outcome, "ready");
  assert.deepEqual(calls, []);
  api.claim = () => ({ claimed: false });
  assert.equal(processPull(588, {}, api, CI).outcome, "waiting");
  api.claim = () => ({ claimed: true });
  api.prepare = () => "c".repeat(40);
  const stale = processPull(588, {}, api, CI);
  assert.equal(stale.outcome, "waiting");
  assert.ok(stale.reason.includes("--merge"));
  assert.ok(!calls.some((call) => call.startsWith("review:")));
  assert.equal(calls.at(-1), "release");
});

const headOf = (number) => String(number).padStart(40, "1");

function queueApi({
  stale = [],
  broken = [],
  code = 0,
  mergeThrows = [],
  releaseThrows = [],
  ciFailsAfterReview = false,
  syncThrows = false,
  syncConflicts = [],
  baseSha = BASE,
  headShas = {},
} = {}) {
  const store = [];
  const reviewed = [];
  const synced = [];
  const api = {
    login: () => "review-status-app[bot]",
    pull: (number) => {
      if (broken.includes(number)) throw new Error(`pull ${number} failed`);
      return {
        ...PR,
        number,
        head: { ...PR.head, sha: headShas[number] ?? headOf(number) },
        base: { ...PR.base, sha: baseSha },
      };
    },
    files: () => ({ count: 1, paths: ["docs/example.md"] }),
    diffFiles: () => ["docs/example.md"],
    checks: () =>
      ciFailsAfterReview && reviewed.length > 0
        ? CHECKS.map((check) => ({ ...check, conclusion: "FAILURE" }))
        : CHECKS,
    statuses: (head) => store.filter((status) => status.head === head),
    claim: () => ({ claimed: true }),
    release: (number) => {
      if (releaseThrows.includes(number)) throw new Error("release failed");
      return { released: true };
    },
    prepare: (head) =>
      stale.some((number) => head === headOf(number)) ? "c".repeat(40) : BASE,
    baseChanges: () => [],
    updateBranch: (number) => {
      synced.push(number);
      if (syncThrows) throw new Error("update branch failed");
      if (syncConflicts.includes(number))
        return { updated: false, conflict: true };
      return { updated: true };
    },
    review: (number, kind, info) => {
      reviewed.push(`${number}:${kind}`);
      return { code, receipt: createReviewReceipt(info, CLEAN) };
    },
    publish: (head, context, state, description) =>
      store.unshift({
        head,
        context,
        state,
        description,
        creator: { login: "review-status-app[bot]" },
      }),
    merge: (number) => {
      if (mergeThrows.includes(number)) throw new Error("merge failed");
    },
  };
  return { api, reviewed, synced };
}

test("a stale PR at the front of the queue cannot starve the ready PR behind it", () => {
  const { api, reviewed } = queueApi({ stale: [1] });
  const lines = [];
  const errors = processQueue([1, 2], {}, api, CI, (line) => lines.push(line));
  assert.equal(errors, 0);
  assert.deepEqual(reviewed, ["2:code"]);
  const [first, second] = lines.slice(0, -1).map((line) => JSON.parse(line));
  assert.deepEqual([first.pr, first.outcome], [1, "waiting"]);
  assert.deepEqual([second.pr, second.outcome], [2, "reviewed"]);
  assert.deepEqual(JSON.parse(lines.at(-1)), {
    queueSummary: true,
    candidates: 2,
    processed: 2,
    errors: 0,
    reviewed: 1,
    reviewAttempts: 1,
    branchSyncAttempts: 0,
    merged: 0,
    waiting: 1,
    skipped: 0,
    ready: 0,
  });
});

test("one queue run syncs at most one stale PR and waits for its new CI", () => {
  const { api, reviewed, synced } = queueApi({ stale: [1, 2] });
  const lines = [];
  const errors = processQueue([1, 2], { merge: true }, api, CI, (line) =>
    lines.push(line)
  );
  assert.equal(errors, 0);
  assert.deepEqual(synced, [1]);
  assert.deepEqual(reviewed, []);
  assert.equal(JSON.parse(lines[0]).branchSynced, true);
  assert.equal(JSON.parse(lines.at(-1)).branchSyncAttempts, 1);
  assert.equal(JSON.parse(lines.at(-1)).processed, 1);
});

test("a failed branch-sync attempt stops before syncing another candidate", () => {
  const { api, reviewed, synced } = queueApi({
    stale: [1, 2],
    syncThrows: true,
  });
  const lines = [];
  const errors = processQueue([1, 2], { merge: true }, api, CI, (line) =>
    lines.push(line)
  );
  assert.equal(errors, 1);
  assert.deepEqual(synced, [1]);
  assert.deepEqual(reviewed, []);
  assert.equal(JSON.parse(lines[0]).branchSyncAttempted, true);
  assert.equal(JSON.parse(lines.at(-1)).branchSyncAttempts, 1);
  assert.equal(JSON.parse(lines.at(-1)).processed, 1);
});

test("branch conflicts persist by head and base without starving ready PRs", () => {
  const parent = mkdtempSync(join(tmpdir(), "review-branch-conflicts-"));
  const path = join(parent, "branch-sync-conflicts.json");
  let conflicts = new Map();
  try {
    const first = queueApi({ stale: [1, 2], syncConflicts: [1] });
    const firstLines = [];
    assert.equal(
      processQueue(
        [1, 2, 3],
        { merge: true },
        first.api,
        CI,
        (line) => firstLines.push(line),
        {
          branchSyncConflicts: conflicts,
          persistBranchSyncConflicts: () =>
            writeBranchSyncConflicts(path, conflicts),
        }
      ),
      0
    );
    assert.deepEqual(first.synced, [1]);
    assert.deepEqual(first.reviewed, ["3:code"]);
    assert.deepEqual(conflicts.get(1), { head: headOf(1), base: BASE });
    assert.equal(JSON.parse(firstLines.at(-1)).branchSyncAttempts, 1);

    conflicts = readBranchSyncConflicts(path);
    const retry = queueApi({ stale: [1], syncConflicts: [1] });
    const retryLines = [];
    assert.equal(
      processQueue(
        [1, 4],
        { merge: true },
        retry.api,
        CI,
        (line) => retryLines.push(line),
        { branchSyncConflicts: conflicts }
      ),
      0
    );
    assert.deepEqual(retry.synced, []);
    assert.deepEqual(retry.reviewed, ["4:code"]);
    assert.ok(
      JSON.parse(retryLines[0]).reason.includes("previously conflicted")
    );

    const changedBase = "d".repeat(40);
    const changed = queueApi({
      stale: [1],
      syncConflicts: [1],
      baseSha: changedBase,
    });
    assert.equal(
      processQueue([1], { merge: true }, changed.api, CI, () => undefined, {
        branchSyncConflicts: conflicts,
      }),
      0
    );
    assert.deepEqual(changed.synced, [1]);
    assert.deepEqual(conflicts.get(1), {
      head: headOf(1),
      base: changedBase,
    });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("a release failure after branch sync preserves the one-sync limit", () => {
  const { api, reviewed, synced } = queueApi({
    stale: [1, 2],
    releaseThrows: [1],
  });
  const lines = [];
  const errors = processQueue([1, 2], { merge: true }, api, CI, (line) =>
    lines.push(line)
  );
  assert.equal(errors, 1);
  assert.deepEqual(synced, [1]);
  assert.deepEqual(reviewed, []);
  assert.equal(JSON.parse(lines[0]).branchSyncAttempted, true);
  assert.equal(JSON.parse(lines.at(-1)).branchSyncAttempts, 1);
  assert.equal(JSON.parse(lines.at(-1)).processed, 1);
});

test("a candidate that errors before any review does not stop the queue", () => {
  const { api, reviewed } = queueApi({ broken: [1] });
  const lines = [];
  const errors = processQueue([1, 2], {}, api, CI, (line) => lines.push(line));
  assert.equal(errors, 1);
  assert.deepEqual(reviewed, ["2:code"]);
  const [first, second] = lines.slice(0, -1).map((line) => JSON.parse(line));
  assert.deepEqual([first.pr, first.outcome], [1, "error"]);
  assert.ok(first.reason.includes("pull 1 failed"));
  assert.deepEqual([second.pr, second.outcome], [2, "reviewed"]);
  assert.equal(JSON.parse(lines.at(-1)).errors, 1);
});

test("after a failed review the queue stops: one review per invocation", () => {
  const { api, reviewed } = queueApi({ code: 1 });
  const lines = [];
  const errors = processQueue([1, 2], {}, api, CI, (line) => lines.push(line));
  assert.equal(errors, 1);
  assert.deepEqual(reviewed, ["1:code"]);
  assert.equal(lines.length, 2);
  assert.equal(JSON.parse(lines.at(-1)).processed, 1);
});

test("a cached success must come from the trusted issuer and exact base; latest failure wins", () => {
  const { api, calls, statuses } = fake();
  processPull(588, {}, api, CI);
  processPull(588, {}, api, CI);
  assert.equal(calls.filter((call) => call.startsWith("review:")).length, 1);
  assert.equal(
    statusMatches(statuses, CONTEXTS.code, BASE, "code", "someone-else"),
    false
  );
  assert.equal(
    statusMatches(
      statuses,
      CONTEXTS.code,
      "c".repeat(40),
      "code",
      "review-status-app[bot]"
    ),
    false
  );
  statuses.unshift({
    ...statuses.find((status) => status.context === CONTEXTS.code),
    state: "failure",
  });
  assert.equal(
    statusMatches(
      statuses,
      CONTEXTS.code,
      BASE,
      "code",
      "review-status-app[bot]"
    ),
    false
  );
});

test("an untrusted failure status cannot suppress a fresh review", () => {
  const { api, calls, statuses } = fake();
  statuses.push({
    context: CONTEXTS.code,
    state: "failure",
    description: statusDescription(BASE, "code"),
    creator: { login: "repository-writer" },
  });
  assert.equal(processPull(588, {}, api, CI).outcome, "reviewed");
  assert.ok(calls.includes("review:code"));
});

test("explicit draft review publishes evidence but never merges the draft", () => {
  const { api, calls } = fake();
  api.pull = () => ({ ...PR, draft: true });
  assert.equal(
    processPull(588, { includeDraft: true, merge: true }, api, CI).outcome,
    "reviewed"
  );
  assert.ok(!calls.includes("merge"));
});

test("failed revisions do not spend allowance on automatic repeated reviews", () => {
  const { api, calls } = fake({ code: 1 });
  assert.throws(() => processPull(588, {}, api, CI));
  assert.equal(processPull(588, {}, api, CI).outcome, "waiting");
  assert.equal(calls.filter((call) => call.startsWith("review:")).length, 1);
  assert.throws(() => processPull(588, { retry: true }, api, CI));
  assert.equal(calls.filter((call) => call.startsWith("review:")).length, 2);
});

test("a successful explicit retry supersedes failure for later automatic merging", () => {
  const { api, calls } = fake({ code: 1 });
  assert.throws(() => processPull(588, {}, api, CI));
  api.review = (_number, kind, info) => {
    calls.push(`review:${kind}`);
    return { code: 0, receipt: createReviewReceipt(info, CLEAN) };
  };
  assert.equal(processPull(588, { retry: true }, api, CI).outcome, "reviewed");
  assert.equal(processPull(588, { merge: true }, api, CI).outcome, "merged");
  assert.equal(calls.filter((call) => call.startsWith("review:")).length, 2);
});

test("an error after a review started stops the queue: merge, post-review check or release", () => {
  for (const [name, setup] of [
    ["merge throws", { mergeThrows: [1] }],
    ["CI turns red after the review", { ciFailsAfterReview: true }],
    ["releasing the claim throws", { releaseThrows: [1] }],
  ]) {
    const { api, reviewed } = queueApi(setup);
    const lines = [];
    const errors = processQueue([1, 2], { merge: true }, api, CI, (line) =>
      lines.push(line)
    );
    assert.equal(errors, 1, name);
    assert.deepEqual(
      reviewed,
      ["1:code"],
      `${name}: PR 2 must not be reviewed`
    );
    assert.equal(lines.length, 2, name);
    assert.equal(JSON.parse(lines[0]).outcome, "error", name);
    assert.equal(JSON.parse(lines.at(-1)).reviewAttempts, 1, name);
  }
});

test("an error before any review still lets the next PR be reviewed", () => {
  const { api, reviewed } = queueApi({ broken: [1] });
  const errors = processQueue(
    [1, 2],
    { merge: true },
    api,
    CI,
    () => undefined
  );
  assert.equal(errors, 1);
  assert.deepEqual(reviewed, ["2:code"]);
});

test("a cached review does not consume this invocation's review allowance", () => {
  const { api, reviewed } = queueApi({ mergeThrows: [1] });
  const initialErrors = processQueue([1], {}, api, CI, () => undefined);
  assert.equal(initialErrors, 0);
  assert.deepEqual(reviewed, ["1:code"]);

  reviewed.length = 0;
  const errors = processQueue(
    [1, 2],
    { merge: true },
    api,
    CI,
    () => undefined
  );
  assert.equal(errors, 1);
  assert.deepEqual(reviewed, ["2:code"]);
});

test("cached review continues to the next PR when merging is disabled", () => {
  const { api, reviewed } = queueApi();
  const initialErrors = processQueue([1], {}, api, CI, () => undefined);
  assert.equal(initialErrors, 0);
  assert.deepEqual(reviewed, ["1:code"]);

  reviewed.length = 0;
  const errors = processQueue([1, 2], {}, api, CI, () => undefined);
  assert.equal(errors, 0);
  assert.deepEqual(reviewed, ["2:code"]);
});

test("dependency-first queue order puts a stacked PR before its descendant", () => {
  const candidates = [
    {
      number: 10,
      headRefOid: "a".repeat(40),
      createdAt: "2026-10-03T00:00:00Z",
    },
    {
      number: 11,
      headRefOid: "b".repeat(40),
      createdAt: "2026-10-01T00:00:00Z",
    },
    {
      number: 12,
      headRefOid: "c".repeat(40),
      createdAt: "2026-10-02T00:00:00Z",
    },
  ];
  assert.deepEqual(
    dependencyFirst(
      candidates,
      (parent, child) => parent === "a".repeat(40) && child === "c".repeat(40)
    ),
    [11, 10, 12]
  );
});

test("dry-run reports every candidate and performs no claims or model calls", () => {
  const { api, reviewed } = queueApi();
  const lines = [];
  processQueue([1, 2], { dryRun: true }, api, CI, (line) => lines.push(line));
  assert.deepEqual(reviewed, []);
  assert.deepEqual(
    lines.slice(0, -1).map((line) => JSON.parse(line).outcome),
    ["ready", "ready"]
  );
  assert.equal(JSON.parse(lines.at(-1)).ready, 2);
});

test("legacy --merge goes through land.mjs, never a raw gh pr merge", () => {
  const calls = [];
  const api = services("/repo", (name, args) => {
    calls.push([name, ...args]);
    return { status: 0, stdout: "" };
  });
  api.merge(588, HEAD);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], process.execPath);
  assert.ok(calls[0][1].endsWith("scripts/agents/land.mjs"));
  assert.deepEqual(calls[0].slice(2), [
    "588",
    "--repo",
    GRENMET_REPO,
    "--head",
    HEAD,
    "--merge",
  ]);
  assert.ok(!calls.some((call) => call.includes("gh")));
});

test("a refused or unconfirmed land.mjs merge is not treated as merged", () => {
  const exit = (status) =>
    services("/repo", () => ({ status, stdout: "" })).merge(588, HEAD);
  assert.doesNotThrow(() => exit(0));
  assert.doesNotThrow(() => exit(4));
  for (const status of [1, 3, 5]) assert.throws(() => exit(status));
});

const OWNER_FILES = ["scripts/agents/worker.mjs"];
const HOUR = 3_600_000;

test("a settled owner-merge PR is not claimed again on the next run", () => {
  const settled = new Map();
  const options = { merge: true, settled };
  const first = fake({ files: OWNER_FILES });
  assert.equal(processPull(588, options, first.api, CI).outcome, "reviewed");
  assert.deepEqual(
    first.calls.filter((call) => call === "claim" || call === "release"),
    ["claim", "release"]
  );

  const second = fake({ files: OWNER_FILES });
  const result = processPull(588, options, second.api, CI);
  assert.equal(result.outcome, "skipped");
  assert.ok(!second.calls.some((call) => ["claim", "release"].includes(call)));
});

test("a new head, base or label re-opens a settled PR", () => {
  for (const change of [
    { labels: [{ name: "risk:high" }] },
    { baseTip: "d".repeat(40), mergeBase: "d".repeat(40) },
  ]) {
    const settled = new Map();
    const options = { merge: true, settled };
    processPull(588, options, fake({ files: OWNER_FILES }).api, CI);
    const next = fake({ files: OWNER_FILES, ...change });
    processPull(588, options, next.api, CI);
    assert.ok(next.calls.includes("claim"));
  }
  const settled = new Map();
  processPull(
    588,
    { merge: true, settled },
    fake({ files: OWNER_FILES }).api,
    CI
  );
  const moved = fake({ files: OWNER_FILES });
  settled.get(588).head = "e".repeat(40);
  processPull(588, { merge: true, settled }, moved.api, CI);
  assert.ok(moved.calls.includes("claim"));
});

test("--retry ignores the settled record", () => {
  const settled = new Map();
  processPull(
    588,
    { merge: true, settled },
    fake({ files: OWNER_FILES }).api,
    CI
  );
  const again = fake({ files: OWNER_FILES });
  processPull(588, { merge: true, retry: true, settled }, again.api, CI);
  assert.ok(again.calls.includes("claim"));
});

test("a merged PR leaves no settled record", () => {
  const settled = new Map();
  const options = { merge: true, settled };
  assert.equal(processPull(588, options, fake().api, CI).outcome, "merged");
  assert.equal(settled.size, 0);
});

test("a date hold in the PR body skips the PR with no claim until it lifts", () => {
  const body = "Contract migration: **do not merge before 2026-12-16**.";
  const now = Date.parse("2026-12-14T12:00:00Z");
  const held = fake({ files: OWNER_FILES, pull: { body } });
  const result = processPull(588, { merge: true, now }, held.api, CI);
  assert.equal(result.outcome, "skipped");
  assert.deepEqual(held.calls, []);

  const lifted = fake({ files: OWNER_FILES, pull: { body } });
  processPull(
    588,
    { merge: true, now: Date.parse("2026-12-16T00:00:00Z") },
    lifted.api,
    CI
  );
  assert.ok(lifted.calls.includes("claim"));
});

test("hold labels skip the PR; hold wording is parsed", () => {
  const labelled = fake({ labels: [{ name: "waiting-on-client" }] });
  assert.equal(processPull(588, {}, labelled.api, CI).outcome, "skipped");
  assert.deepEqual(labelled.calls, []);
  const now = Date.parse("2026-12-14T00:00:00Z");
  assert.ok(reviewHold({ body: "Held until 2026-12-16" }, now)?.until);
  assert.ok(reviewHold({ body: "hold until: 2026-12-16" }, now));
  assert.equal(reviewHold({ body: "Held until 2026-12-10" }, now), null);
  assert.equal(reviewHold({ body: "ordinary text", labels: [] }, now), null);
});

test("a waiting PR backs off 5 minutes, then doubles up to an hour", () => {
  const settled = new Map();
  const stale = () =>
    fake({ baseTip: BASE, mergeBase: "d".repeat(40), files: ["docs/a.md"] });
  const t0 = Date.parse("2026-12-14T00:00:00Z");
  const options = { settled, allowBranchSync: false };
  const run1 = stale();
  assert.equal(
    processPull(588, { ...options, now: t0 }, run1.api, CI).outcome,
    "waiting"
  );
  assert.equal(settled.get(588).retryAt, t0 + 5 * 60_000);

  const early = stale();
  assert.equal(
    processPull(588, { ...options, now: t0 + 60_000 }, early.api, CI).outcome,
    "skipped"
  );
  assert.ok(!early.calls.includes("claim"));

  processPull(588, { ...options, now: t0 + 6 * 60_000 }, stale().api, CI);
  assert.equal(settled.get(588).attempts, 2);
  assert.equal(settled.get(588).retryAt, t0 + 6 * 60_000 + 10 * 60_000);
  let at = t0;
  for (let n = 0; n < 8; n++) {
    at = settled.get(588).retryAt;
    processPull(588, { ...options, now: at }, stale().api, CI);
  }
  assert.equal(settled.get(588).retryAt - at, HOUR);
});

test("settled records round-trip through a private file", () => {
  const dir = mkdtempSync(join(tmpdir(), "settled-"));
  const path = join(dir, "settled.json");
  try {
    const settled = new Map([
      [
        588,
        {
          head: HEAD,
          base: BASE,
          labels: "",
          merge: true,
          attempts: 0,
          failures: 0,
          unusable: 0,
          retryAt: null,
        },
      ],
    ]);
    writeSettled(path, settled);
    assert.equal(statSync(path).mode % 64, 0);
    assert.deepEqual(readSettled(path), settled);
    assert.equal(readSettled(join(dir, "missing.json")).size, 0);
    writeFileSync(path, "[]");
    assert.equal(readSettled(path).size, 0);
    writeFileSync(path, "{not json");
    assert.equal(readSettled(path).size, 0);
    assert.match(
      settledPath("/repo", true, () => ({ status: 0, stdout: "/x/.git\n" })),
      ADVISORY_SETTLED_FILE
    );
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("a PR that lost the per-run sync budget is not backed off", () => {
  const settled = new Map();
  const { api } = fake({ mergeBase: "d".repeat(40), files: ["docs/a.md"] });
  const result = processPull(
    588,
    { merge: true, settled, allowBranchSync: false },
    api,
    CI
  );
  assert.equal(result.outcome, "waiting");
  assert.equal(settled.size, 0);
});

test("only a line-leading hold phrase holds; --pr overrides a hold", () => {
  const now = Date.parse("2026-12-14T00:00:00Z");
  assert.equal(
    reviewHold({ body: "we cannot hold until 2027-01-01 for this" }, now),
    null
  );
  assert.ok(
    reviewHold({ body: "Notes\n**Do not merge before 2026-12-16**" }, now)
  );
  const held = fake({ labels: [{ name: "hold" }] });
  processPull(588, { explicit: true }, held.api, CI);
  assert.ok(held.calls.includes("claim"));
});

test("a check failing on 3+ PRs alerts the phone issue once a day", () => {
  const comments = [];
  const logs = [];
  const base = (extra = {}) => ({
    sharedFailures: () => ["Enforce image vulnerability policy"],
    alertIssue: () => 2663,
    recentAlerts: () => "",
    comment: (issue, body) => comments.push([issue, body]),
    ...extra,
  });
  const now = Date.parse("2026-12-18T12:00:00Z");
  assert.deepEqual(
    alertSharedFailures(base(), (l) => logs.push(l), now),
    ["Enforce image vulnerability policy"]
  );
  assert.equal(comments.length, 1);
  assert.equal(comments[0][0], 2663);
  assert.ok(
    comments[0][1].startsWith(
      "Shared CI failure: Enforce image vulnerability policy"
    )
  );
  // Already alerted in the last 24 hours: silent.
  assert.deepEqual(
    alertSharedFailures(
      base({
        recentAlerts: (_issue, since) => {
          assert.equal(since, "2026-12-17T12:00:00.000Z");
          return "Shared CI failure: Enforce image vulnerability policy";
        },
      }),
      (line) => line,
      now
    ),
    []
  );
  assert.equal(comments.length, 1);
});

test("shared-failure alert: nothing shared, no issue, or an error never throws", () => {
  const logs = [];
  const log = (l) => logs.push(l);
  assert.deepEqual(alertSharedFailures({ sharedFailures: () => [] }, log), []);
  assert.deepEqual(alertSharedFailures({}, log), []);
  assert.deepEqual(
    alertSharedFailures(
      { sharedFailures: () => ["x"], alertIssue: () => null },
      log
    ),
    []
  );
  assert.ok(logs[0].includes("No open factory-landed issue"));
  assert.deepEqual(
    alertSharedFailures(
      {
        sharedFailures: () => {
          throw new Error("gh down");
        },
      },
      log
    ),
    []
  );
  assert.ok(logs[1].includes("gh down"));
});

test("check names are made inert before they go into a comment", () => {
  assert.equal(safeCheckName("ci / api (3.14)"), "ci / api (3.14)");
  assert.equal(
    safeCheckName("x @team [a](http://e) `rm` <b>"),
    "x team a(http://e) rm b"
  );
  assert.equal(safeCheckName("a".repeat(200)).length, 80);
});

test("trusted instruction bundles for each review kind fit under the cap", () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const widest = [
    "apps/api/fastapi/src/auth/service.py",
    "apps/api/fastapi/src/content_distribution/routes.py",
    "apps/web/admin/src/app/page.tsx",
    "packages/auth/src/index.ts",
  ];
  for (const role of ["code-reviewer", "security-reviewer"]) {
    const text = trustedReviewInstructions(root, role, widest);
    const bytes = Buffer.byteLength(text, "utf8");
    assert.ok(
      bytes < MAX_TRUSTED_INSTRUCTIONS * 0.9,
      `${role} bundle is ${bytes} bytes, over 90% of the cap`
    );
  }
});

test("security excerpt drops reference sections and keeps the policy", () => {
  const text = [
    "# T",
    "## Rules For Engineers",
    "keep",
    "## Image vulnerability policy",
    "drop",
    "## Authorization Model",
    "keep2",
  ].join("\n");
  const out = securityReviewExcerpt(text);
  assert.ok(out.includes("keep2") && !out.includes("drop\n"));
  assert.ok(out.includes("Omitted from this trusted excerpt"));
});

const MIN = 60_000;
const T0 = Date.parse("2026-12-22T00:00:00Z");

/** Advisory run helper: one fake API whose review result is configurable. */
function advisoryRun(settled, at, extra = {}, apiOptions = {}) {
  const made = fake(apiOptions);
  const base = made.api.review;
  made.api.review = (number, kind, info) => {
    const result = base(number, kind, info);
    return extra.reviewResult ? extra.reviewResult(kind, info) : result;
  };
  let outcome;
  let error;
  try {
    outcome = processPull(
      588,
      { advisory: true, settled, now: at, ...extra.options },
      made.api,
      []
    );
  } catch (thrown) {
    error = thrown;
  }
  return { ...made, outcome, error };
}

const failingReview = (_kind, info) => ({
  code: 1,
  receipt: createReviewReceipt(info, { ...CLEAN, status: "incomplete" }),
});

test("a failed advisory review backs off 5 minutes and doubles, with no claim while waiting", () => {
  const settled = new Map();
  const first = advisoryRun(settled, T0, { reviewResult: failingReview });
  assert.ok(first.error);
  assert.equal(settled.get(588).retryAt, T0 + 5 * MIN);

  const early = advisoryRun(settled, T0 + MIN, { reviewResult: failingReview });
  assert.equal(early.outcome.outcome, "skipped");
  assert.deepEqual(early.calls, []);

  const second = advisoryRun(settled, T0 + 5 * MIN, {
    reviewResult: failingReview,
  });
  assert.ok(second.error);
  assert.ok(second.calls.includes("review:code"));
  assert.equal(settled.get(588).retryAt, T0 + 5 * MIN + 10 * MIN);
});

test("after three failed advisory reviews the head stays skipped until head, base, labels or --retry change it", () => {
  const settled = new Map();
  let at = T0;
  for (let n = 0; n < 3; n++) {
    assert.ok(advisoryRun(settled, at, { reviewResult: failingReview }).error);
    at += 2 * HOUR;
  }
  assert.equal(settled.get(588).retryAt, null);

  const stuck = advisoryRun(settled, at + 100 * HOUR);
  assert.equal(stuck.outcome.outcome, "skipped");
  assert.deepEqual(stuck.calls, []);

  const relabelledSettled = new Map([[588, { ...settled.get(588) }]]);
  const beforeRelabel = { ...relabelledSettled.get(588) };
  assert.equal(beforeRelabel.failures, 3);
  assert.equal(beforeRelabel.labels, "");
  const relabelled = advisoryRun(
    relabelledSettled,
    at,
    { reviewResult: failingReview },
    { labels: [{ name: "risk:low" }] }
  );
  assert.ok(relabelled.error);
  assert.ok(relabelled.calls.includes("claim"));
  assert.equal(relabelledSettled.get(588).labels, "risk:low");
  assert.equal(relabelledSettled.get(588).failures, 1);
  assert.equal(relabelledSettled.get(588).attempts, 1);
  assert.notEqual(relabelledSettled.get(588).retryAt, null);

  const newHead = advisoryRun(
    settled,
    at,
    { reviewResult: failingReview },
    { pull: { head: { ...PR.head, sha: "e".repeat(40) } } }
  );
  assert.ok(newHead.error);
  assert.equal(settled.get(588).head, "e".repeat(40));
  assert.equal(settled.get(588).failures, 1);
  settled.set(588, { ...beforeRelabel });

  const failedAgain = new Map();
  for (let n = 0; n < 3; n++)
    advisoryRun(failedAgain, T0, {
      reviewResult: failingReview,
      options: { retry: true },
    });
  assert.equal(failedAgain.get(588).failures, 1);

  const retried = advisoryRun(settled, at, { options: { retry: true } });
  assert.equal(retried.outcome.outcome, "reviewed");

  const otherBase = new Map(settled);
  otherBase.get(588).base = "f".repeat(40);
  assert.ok(advisoryRun(otherBase, at).calls.includes("claim"));
});

test("a hand run with --pr leaves the settled file untouched, even when the review fails", () => {
  const root = mkdtempSync(join(tmpdir(), "review-hand-retry-"));
  const realLog = console.log;
  const realError = console.error;
  try {
    assert.equal(spawnSync("git", ["init", "-q"], { cwd: root }).status, 0);
    const path = settledPath(root, true);
    const finalRecord = new Map([
      [
        588,
        {
          head: HEAD,
          base: BASE,
          labels: "",
          merge: false,
          attempts: 3,
          failures: 3,
          retryAt: null,
        },
      ],
    ]);
    writeSettled(path, finalRecord);
    const before = readFileSync(path, "utf8");
    const { api, calls } = fake();
    const base = api.review;
    api.review = (number, kind, info) => {
      base(number, kind, info);
      return failingReview(kind, info);
    };
    console.log = () => undefined;
    console.error = () => undefined;
    assert.equal(run(["--pr", "588", "--advisory", "--retry"], root, api), 1);
    assert.ok(calls.includes("review:code"));
    assert.equal(readFileSync(path, "utf8"), before);
  } finally {
    console.log = realLog;
    console.error = realError;
    rmSync(root, { recursive: true, force: true });
  }
});

test("a failing settled-state write does not replace the review failure or lift the one-attempt limit", () => {
  const settled = new Map();
  const { api, reviewed } = queueApi();
  const original = api.review;
  api.review = (number, kind, info) => {
    original(number, kind, info);
    return failingReview(kind, info);
  };
  const logged = [];
  const realError = console.error;
  console.error = (...args) => logged.push(args.join(" "));
  const lines = [];
  let errors;
  try {
    errors = processQueue(
      [1, 2],
      { advisory: true, settled, now: T0 },
      api,
      [],
      (line) => lines.push(line),
      {
        settled,
        persistSettled: () => {
          throw new Error("disk full");
        },
      }
    );
  } finally {
    console.error = realError;
  }
  assert.equal(errors, 1);
  assert.deepEqual(reviewed, ["1:code"]);
  const failure = JSON.parse(lines[0]);
  assert.equal(failure.outcome, "error");
  assert.notEqual(failure.reason, "disk full");
  assert.deepEqual(logged, [
    "PR 1: could not write the settled state: disk full",
  ]);
});

test("a failing settled-state write after a completed review does not become an unmarked error", () => {
  const settled = new Map();
  const { api, reviewed } = queueApi();
  const logged = [];
  const realError = console.error;
  console.error = (...args) => logged.push(args.join(" "));
  const lines = [];
  let errors;
  try {
    errors = processQueue(
      [1, 2],
      { advisory: true, settled, now: T0 },
      api,
      [],
      (line) => lines.push(line),
      {
        persistSettled: () => {
          throw new Error("disk full");
        },
      }
    );
  } finally {
    console.error = realError;
  }
  assert.equal(errors, 0);
  assert.deepEqual(reviewed, ["1:code"]);
  assert.equal(logged[0], "PR 1: could not write the settled state: disk full");
});

test("a failure after the comment is posted still counts as a posted review, so the limit can be reached", () => {
  const settled = new Map();
  const { api, reviewed } = queueApi();
  const realError = console.error;
  console.error = () => undefined;
  try {
    let at = T0;
    for (let n = 1; n <= 3; n++) {
      const errors = processQueue(
        [1],
        { advisory: true, settled, now: at },
        api,
        [],
        () => undefined,
        {
          persistAdvisoryReviewCache: () => {
            throw new Error("cache write failed");
          },
        }
      );
      assert.equal(errors, 1);
      assert.equal(settled.get(1).failures, n);
      at += 2 * HOUR;
    }
  } finally {
    console.error = realError;
  }
  assert.equal(settled.get(1).retryAt, null);
  assert.deepEqual(reviewed, ["1:code", "1:code", "1:code"]);
  processQueue(
    [1],
    { advisory: true, settled, now: T0 + 100 * HOUR },
    api,
    [],
    () => undefined
  );
  assert.equal(reviewed.length, 3);
});

test("an incomplete advisory review (exit 0, receipt not completed) backs off too", () => {
  const settled = new Map();
  const run1 = advisoryRun(settled, T0, {
    reviewResult: (_kind, info) => ({
      code: 0,
      receipt: createReviewReceipt(info, { ...CLEAN, status: "incomplete" }),
    }),
  });
  assert.ok(run1.error);
  assert.equal(settled.get(588).failures, 1);
  assert.equal(advisoryRun(settled, T0 + MIN).outcome.outcome, "skipped");
});

test("a posted code review does not make a later security outage count", () => {
  const settled = new Map();
  const outage = (n) =>
    advisoryRun(
      settled,
      T0 + n * 2 * HOUR,
      {
        reviewResult: (kind, info) => {
          if (n < 2) return { code: NO_REVIEW_STATUS, receipt: null };
          return kind === "code"
            ? { code: 0, receipt: createReviewReceipt(info, CLEAN) }
            : { code: 1, receipt: null };
        },
      },
      { labels: ["risk:high"] }
    );
  outage(0);
  outage(1);
  const mixed = outage(2);
  assert.ok(mixed.calls.includes("review:security"));
  assert.equal(settled.get(588).failures, 2);
  assert.notEqual(settled.get(588).retryAt, null);
});

test("answers without an opened file are never reviews and stop after three tries on a head", () => {
  const settled = new Map();
  const { api, reviewed } = queueApi();
  api.review = (number, kind) => {
    reviewed.push(`${number}:${kind}`);
    return { code: NO_REVIEW_STATUS, receipt: null };
  };
  const cache = new Map();
  const lines = [];
  for (let attempt = 0; attempt < 6; attempt++)
    processQueue(
      [1],
      {
        advisory: true,
        settled,
        advisoryReviewCache: cache,
        now: T0 + attempt * 2 * HOUR,
      },
      api,
      [],
      (line) => lines.push(line)
    );
  assert.equal(reviewed.length, 3);
  assert.equal(cache.size, 0);
  assert.equal(settled.get(1).retryAt, null);
  assert.match(JSON.parse(lines[0]).reason, NO_REVIEW_REASON);
});

test("a too-large diff is a final skip: no error, the queue goes on, the next run takes no claim", () => {
  const settled = new Map();
  const { api, reviewed } = queueApi();
  const original = api.review;
  api.review = (number, kind, info) => {
    if (number === 1) {
      reviewed.push(`${number}:${kind}`);
      return { code: DIFF_TOO_LARGE_STATUS, receipt: null };
    }
    return original(number, kind, info);
  };
  const lines = [];
  const options = { advisory: true, settled, now: T0 };
  const errors = processQueue([1, 2], options, api, [], (line) =>
    lines.push(line)
  );
  assert.equal(errors, 0);
  assert.deepEqual(reviewed, ["1:code", "2:code"]);
  const first = JSON.parse(lines[0]);
  assert.equal(first.outcome, "skipped");
  assert.equal(first.reason, "The diff is too large for the advisory review.");
  assert.equal(settled.get(1).retryAt, null);

  const again = [];
  processQueue([1, 2], { ...options, now: T0 + HOUR }, api, [], (line) =>
    again.push(line)
  );
  assert.deepEqual(reviewed, ["1:code", "2:code"]);
  assert.equal(JSON.parse(again[0]).outcome, "skipped");
});

test("with code and security both required, a failed security review keeps the code review cached for the next run", () => {
  const settled = new Map();
  const cache = new Map();
  let persisted;
  const options = {
    advisory: true,
    settled,
    advisoryReviewCache: cache,
    persistAdvisoryReviewCache: () => {
      persisted = new Map(cache);
    },
  };
  const files = [".github/workflows/check.yml"];
  const reviewResult = (kind, info) =>
    kind === "security"
      ? failingReview(kind, info)
      : { code: 0, receipt: createReviewReceipt(info, CLEAN) };
  const first = advisoryRun(settled, T0, { reviewResult, options }, { files });
  assert.ok(first.error);
  assert.ok(persisted.has(advisoryReviewCacheKey(588, HEAD, "code")));

  const second = advisoryRun(
    settled,
    T0 + 6 * MIN,
    { reviewResult, options },
    { files }
  );
  assert.ok(second.error);
  assert.ok(!second.calls.includes("review:code"));
  assert.ok(second.calls.includes("review:security"));
});

const noReceipt = () => ({ code: 1, receipt: null });

function captureStderr(action) {
  const lines = [];
  const original = console.error;
  console.error = (line) => lines.push(String(line));
  try {
    action();
  } finally {
    console.error = original;
  }
  return lines;
}

test("failed attempts that posted no review back off at the cap and are never final", () => {
  const settled = new Map();
  let at = T0;
  const waits = [];
  for (let n = 0; n < 6; n++) {
    const early = n === 0 ? null : advisoryRun(settled, at - MIN);
    if (early) {
      assert.equal(early.outcome.outcome, "skipped");
      assert.deepEqual(early.calls, []);
    }
    const attempt = advisoryRun(settled, at, { reviewResult: noReceipt });
    assert.ok(attempt.error);
    assert.ok(attempt.calls.includes("review:code"));
    assert.notEqual(settled.get(588).retryAt, null);
    waits.push(settled.get(588).retryAt - at);
    at = settled.get(588).retryAt;
  }
  assert.deepEqual(
    waits,
    [5, 10, 20, 40, 60, 60].map((m) => m * MIN)
  );
  assert.equal(settled.get(588).failures, 0);
});

test("three unusable reviews are the limit for a head, also when base or labels move", () => {
  const settled = new Map();
  const reviewResult = () => ({ code: NO_REVIEW_STATUS, receipt: null });
  const changes = [
    {},
    { baseTip: "e".repeat(40) },
    { labels: [{ name: "risk:low" }] },
  ];
  const lines = captureStderr(() => {
    for (const [n, change] of changes.entries()) {
      const run = advisoryRun(settled, T0 + n * HOUR, { reviewResult }, change);
      assert.ok(run.calls.includes("review:code"), String(n));
    }
  });
  assert.equal(settled.get(588).unusable, 3);
  assert.equal(settled.get(588).labels, "risk:low");
  assert.equal(settled.get(588).retryAt, null);
  assert.match(lines.at(-1), UNTIL_NEW_HEAD);
  for (const change of changes) {
    const run = advisoryRun(settled, T0 + 9 * HOUR, { reviewResult }, change);
    assert.equal(run.outcome.outcome, "skipped");
    assert.deepEqual(run.calls, []);
  }
  const newHead = { pull: { head: { ...PR.head, sha: "e".repeat(40) } } };
  assert.ok(
    advisoryRun(settled, T0 + 9 * HOUR, {}, newHead).calls.includes("claim")
  );
});

test("a finished code review does not reset the unusable security reviews of a head", () => {
  const settled = new Map();
  const options = { advisoryReviewCache: new Map() };
  const files = [".github/workflows/check.yml"];
  const reviewResult = (kind, info) =>
    kind === "security"
      ? { code: NO_REVIEW_STATUS, receipt: null }
      : { code: 0, receipt: createReviewReceipt(info, CLEAN) };
  for (const n of [0, 1])
    advisoryRun(
      settled,
      T0 + n * HOUR,
      { reviewResult, options },
      { baseTip: BASE, files }
    );
  assert.equal(settled.get(588).unusable, 2);
  const codeOnly = advisoryRun(
    settled,
    T0 + 3 * HOUR,
    { reviewResult, options },
    { files: ["README.md"] }
  );
  assert.equal(codeOnly.outcome.outcome, "reviewed");
  assert.equal(settled.get(588).unusable, 2);
});

test("unusable reviews are kept while a pull request is a draft", () => {
  const root = mkdtempSync(join(tmpdir(), "review-draft-"));
  const realLog = console.log;
  try {
    assert.equal(spawnSync("git", ["init", "-q"], { cwd: root }).status, 0);
    const path = settledPath(root, true);
    const entry = {
      head: HEAD,
      base: BASE,
      labels: "",
      merge: false,
      attempts: 2,
      failures: 2,
      unusable: 2,
      retryAt: T0,
    };
    // 588 and 589 are no candidates of this run.
    writeSettled(
      path,
      new Map([
        [588, entry],
        [589, { ...entry, unusable: 0 }],
      ])
    );
    const { api } = queueApi();
    api.list = () => [1];
    console.log = () => undefined;
    assert.equal(run(["--once", "--advisory"], root, api), 0);
    const after = readSettled(path);
    assert.equal(after.get(588).unusable, 2);
    assert.equal(after.has(589), false);
  } finally {
    console.log = realLog;
    rmSync(root, { recursive: true, force: true });
  }
});

test("the back-off starts when the failed review ends", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const settled = new Map();
  const reviewResult = (kind, info) => {
    t.mock.timers.tick(15 * MIN);
    return noReceipt(kind, info);
  };
  assert.ok(advisoryRun(settled, undefined, { reviewResult }).error);
  assert.equal(settled.get(588).retryAt, Date.now() + 5 * MIN);
  assert.ok(Date.now() >= T0 + 15 * MIN);
});

test("three failed attempts with a posted review are final and say so once", () => {
  const settled = new Map();
  let at = T0;
  const lines = captureStderr(() => {
    for (let n = 0; n < 3; n++) {
      assert.ok(
        advisoryRun(settled, at, { reviewResult: failingReview }).error
      );
      at = settled.get(588).retryAt ?? at;
    }
  });
  assert.equal(settled.get(588).retryAt, null);
  assert.deepEqual(lines, [
    "PR 588: 3 advisory reviews failed on this head; no more attempts by the queue until the head, base or labels change. A hand run with --pr 588 --advisory --retry is one forced attempt and leaves this count unchanged.",
  ]);
});

test("only posted reviews count toward the limit when attempts are mixed", () => {
  const settled = new Map();
  const steps = [
    noReceipt,
    failingReview,
    noReceipt,
    failingReview,
    failingReview,
  ];
  let at = T0;
  const finals = [];
  const lines = captureStderr(() => {
    for (const reviewResult of steps) {
      advisoryRun(settled, at, { reviewResult });
      finals.push(settled.get(588).retryAt === null);
      at = settled.get(588).retryAt ?? at;
    }
  });
  assert.deepEqual(finals, [false, false, false, false, true]);
  assert.equal(settled.get(588).failures, 3);
  assert.equal(lines.length, 1);
});

test("a receipt for a different head does not count as a posted review", () => {
  const settled = new Map();
  const other = (_kind, info) => ({
    code: 1,
    receipt: { ...createReviewReceipt(info, CLEAN), head: "9".repeat(40) },
  });
  let at = T0;
  for (let n = 0; n < 4; n++) {
    advisoryRun(settled, at, { reviewResult: other });
    at = settled.get(588).retryAt;
  }
  assert.equal(settled.get(588).failures, 0);
  assert.notEqual(settled.get(588).retryAt, null);
});
