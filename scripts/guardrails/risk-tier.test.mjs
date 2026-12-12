import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  escapeRegExp,
  HIGH_API_DOMAINS,
  loadModuleTiers,
  MODULE_TIERS_PATH,
  prFiles,
  printable,
  prRiskTier,
  riskTier,
  STANDARD_API_DOMAINS,
  tierListViolations,
  unlistedApiModulePattern,
} from "./risk-tier.mjs";

const DENIED_PATTERN = /denied/u;

const SCRIPT = fileURLToPath(new URL("./risk-tier.mjs", import.meta.url));
const PR_FILES_USAGE = /--pr-files <json>/u;
const RISK_HIGH = /risk-tier: high/u;
const CAP_LOWERED = /cap was lowered/u;
const FRESH_BELOW = /fresh was added at standard/u;
const INCOMPLETE = /only 1 of 3001/u;

const tier = (...files) => riskTier(files).tier;
// One page of the pulls/{n}/files API, as `gh api --paginate --slurp` wraps it.
const page = (...names) => names.map((filename) => ({ filename }));

test("docs and tests only are low risk", () => {
  assert.equal(tier("docs/operations/release-runbook.md"), "low");
  assert.equal(tier("README.md", "docs/x.md"), "low");
  assert.equal(tier("apps/api/fastapi/tests/hr/test_leave.py"), "low");
  assert.equal(tier("apps/web/gms/src/lib/cms.test.ts"), "low");
});

test("agent-rules files are high (owner-merge with review lines)", () => {
  for (const file of [
    "AGENTS.md",
    "apps/web/gms/AGENTS.md",
    "apps/api/fastapi/src/wxwatch/AGENTS.md",
    ".claude/agents/security-reviewer.md",
    ".claude/skills/commit/SKILL.md",
    ".claude/commands/x.md",
    ".agents/skills/x/SKILL.md",
    ".codex/rules/default.rules",
    "docs/agents/workflow.md",
    "scripts/guardrails/skill-lint.test.mjs",
  ])
    assert.equal(tier(file), "high", file);
  // Controls: other docs and a file merely named like the rules stay low.
  assert.equal(tier("docs/agents-history.md"), "low");
  assert.equal(tier("docs/web/AGENTS-notes.md"), "low");
});

test("ordinary source changes are standard", () => {
  assert.equal(tier("apps/web/gms/src/app/page.tsx"), "standard");
  assert.equal(tier("apps/api/fastapi/src/almanac/service.py"), "standard");
  assert.equal(tier("docs/x.md", "packages/ui/src/lib/utils.ts"), "standard");
});

test("security, data, delivery and dependency surfaces are high", () => {
  for (const file of [
    "apps/api/fastapi/src/auth/policy.py",
    "apps/api/fastapi/src/auth/permissions.py",
    "apps/api/fastapi/alembic/versions/0001_x.py",
    "apps/api/fastapi/src/wxwatch/migrations/versions/0002_y.py",
    "packages/auth/src/server/session.ts",
    "apps/web/auth/src/app/page.tsx",
    ".github/workflows/ci-web.yml",
    "infra/docker/docker-compose.prod.yml",
    "apps/web/gms/Dockerfile",
    ".claude/hooks/protect-files.mjs",
    ".codex/config.toml",
    "package.json",
    "apps/web/gms/package.json",
    "packages/ui/package.json",
    "apps/pwa/printix/package.json",
    "geonetcast/pyproject.toml",
    "uv.lock",
    "turbo.json",
    "scripts/guardrails/suppression-baseline.json",
    "scripts/guardrails/coverage-baseline.json",
  ])
    assert.equal(tier(file), "high", file);
});

test("enforcement files and scripts are high, tests among them included", () => {
  for (const file of [
    "scripts/ops/promote-staging.mjs",
    "scripts/ci/closing-issues.mjs",
    "scripts/ci/closing-issues.test.mjs",
    "scripts/guardrails/risk-tier.mjs",
    "scripts/guardrails/risk-tier.test.mjs",
    "scripts/agents/review-worker.mjs",
    "scripts/production/render-env.py",
    "scripts/monitoring/install.sh",
    "scripts/verification/changed.mjs",
    ".husky/pre-commit",
    ".devcontainer/devcontainer.json",
    ".gitleaks.toml",
    ".npmrc",
    ".mcp.json",
    "skills-lock.json",
    "CODEOWNERS",
    "docs/CODEOWNERS",
  ])
    assert.equal(tier(file), "high", file);
  assert.equal(tier("scripts/docs/check-markdown.mjs"), "standard");
});

test("money, access and delivery domains of the API are high", () => {
  for (const file of [
    "apps/api/fastapi/src/bookings/service.py",
    "apps/api/fastapi/src/commerce/service.py",
    "apps/api/fastapi/src/rewards/service.py",
    "apps/api/fastapi/src/contact_forms/router.py",
    "apps/api/fastapi/src/contacts/service.py",
    "apps/api/fastapi/src/feedback/router.py",
    "apps/api/fastapi/src/ticketing/service.py",
    "apps/api/fastapi/src/profile_images/router.py",
    "apps/api/fastapi/src/audit/service.py",
    "apps/api/fastapi/src/feature_flags/service.py",
    "apps/api/fastapi/src/hr/service.py",
    "apps/api/fastapi/src/cases/service.py",
    "apps/api/fastapi/src/main.py",
    "apps/api/fastapi/src/config.py",
    "apps/api/fastapi/src/request_context.py",
    "apps/api/fastapi/src/exceptions.py",
    "apps/api/fastapi/src/database.py",
    "apps/api/fastapi/src/outbox.py",
    "apps/api/fastapi/src/email.py",
    "apps/api/fastapi/src/auth/sessions.py",
    "apps/api/fastapi/src/payments/router.py",
    "apps/api/fastapi/src/payments/providers/stripe.py",
    "apps/api/fastapi/src/billing/service.py",
    "apps/api/fastapi/src/subscriptions/service.py",
    "apps/api/fastapi/src/organisations/api_keys.py",
    "apps/api/fastapi/src/organisations/permissions.py",
    "apps/api/fastapi/src/webhooks/router.py",
    "apps/api/fastapi/src/webhooks_out/delivery.py",
    "apps/api/fastapi/src/push/service.py",
    "apps/api/fastapi/src/storage/uploads.py",
    "apps/api/fastapi/src/dependencies.py",
    "apps/api/fastapi/src/turnstile.py",
    "apps/api/fastapi/src/rate_limit.py",
    "apps/api/fastapi/src/idempotency.py",
  ])
    assert.equal(tier(file), "high", file);
  // Controls: other domains stay standard, and their tests stay low.
  assert.equal(tier("apps/api/fastapi/src/almanac/service.py"), "standard");
  assert.equal(tier("apps/api/fastapi/src/almanac/router.py"), "standard");
  assert.equal(tier("apps/api/fastapi/src/payments_report.py"), "standard");
  assert.equal(tier("apps/api/fastapi/tests/payments/test_router.py"), "low");
});

test("web request gates are high; ordinary web code stays standard", () => {
  for (const file of [
    "apps/web/bookings/src/proxy.ts",
    "apps/web/gms/src/middleware.ts",
    "apps/web/account/src/app/auth/callback/route.ts",
    "apps/web/cap/src/lib/feed-proxy.ts",
  ])
    assert.equal(tier(file), "high", file);
  assert.equal(
    tier("apps/web/bookings/src/components/booking-form.tsx"),
    "standard"
  );
  assert.equal(tier("apps/web/gms/src/lib/proxy-helpers.ts"), "standard");
  assert.equal(tier("apps/web/cap/src/lib/feed.ts"), "standard");
  // API-only domains: a web app folder of the same name is not covered.
  assert.equal(tier("apps/web/bookings/src/app/page.tsx"), "standard");
});

test("every package.json and pyproject.toml is a dependency change", () => {
  for (const file of [
    "packages/auth/package.json",
    "packages/pwa-kit/package.json",
    "apps/pwa/printix/package.json",
    "geonetcast/pyproject.toml",
    "notebooks/pyproject.toml",
  ])
    assert.equal(tier(file), "high", file);
  // Control: a file that only looks like a manifest stays standard.
  assert.equal(tier("packages/ui/src/package-json.ts"), "standard");
  assert.equal(tier("geonetcast/pyproject.toml.example"), "standard");
});

test("one high-risk file makes the whole change high and names it", () => {
  const result = riskTier(["docs/x.md", "uv.lock"]);
  assert.equal(result.tier, "high");
  assert.deepEqual(result.reasons, ["dependencies: uv.lock"]);
});

test("an empty change is standard, never low", () => {
  assert.equal(tier(), "standard");
});

test("API pages give every new and old name and the file count", () => {
  const pages = [
    page("docs/a.md"),
    [{ filename: "docs/b.md", previous_filename: ".github/old.yml" }],
  ];
  assert.deepEqual(prFiles(pages), {
    count: 2,
    names: ["docs/a.md", "docs/b.md", ".github/old.yml"],
  });
  // A rename out of a high-risk path stays high.
  assert.equal(prRiskTier(pages, 2).tier, "high");
  assert.deepEqual(prFiles(null), { count: 0, names: [] });
});

test("a list shorter than changed_files is high, whatever it holds", () => {
  const result = prRiskTier([page("docs/a.md")], 3001);
  assert.equal(result.tier, "high");
  assert.match(result.reasons[0], INCOMPLETE);
  assert.equal(prRiskTier([page("docs/a.md")], 1).tier, "low");
});

test("a file name with a control character is high and cannot pad the count", () => {
  // Raw `--jq` output would split this name into two lines, one of them
  // looking like an extra listed file. The JSON keeps it one entry.
  const forged = "docs/a.md\nN\tdocs/b.md";
  assert.equal(prFiles([page(forged)]).count, 1);
  assert.equal(prRiskTier([page(forged)], 1).tier, "high");
  assert.equal(prRiskTier([page("docs/tab\there.md")], 1).tier, "high");
  assert.equal(prRiskTier([page("docs/del\u007f.md")], 1).tier, "high");
});

test("printed reasons escape control characters so each stays one log line", () => {
  assert.equal(printable("x: docs/a.md"), "x: docs/a.md");
  assert.equal(printable("x: a\n::error::b"), '"x: a\\n::error::b"');
});

test("--pr-files classifies the API JSON without git, as the Labeler runs it", () => {
  const dir = mkdtempSync(join(tmpdir(), "risk-tier-"));
  try {
    const run = (pages, expected) => {
      const file = join(dir, "files.json");
      writeFileSync(file, JSON.stringify(pages));
      const args = [SCRIPT, "--pr-files", file];
      if (expected !== undefined) args.push("--expected", String(expected));
      const result = spawnSync(process.execPath, args, {
        cwd: dir,
        encoding: "utf8",
      });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.split("\n");
    };
    assert.equal(
      run([page("docs/x.md", "apps/web/gms/src/x.test.ts")], 2)[0],
      "risk-tier: low"
    );
    assert.equal(
      run([page("apps/web/gms/src/app/page.tsx")])[0],
      "risk-tier: standard"
    );
    assert.equal(run([[]], 0)[0], "risk-tier: standard");
    const forged = run([page(".github/x\n::error::y")], 1);
    assert.equal(forged[0], "risk-tier: high");
    assert.equal(forged.length, 3);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("--pr-files usage errors exit 2", () => {
  const run = (...args) =>
    spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
  for (const args of [
    ["--pr-files"],
    ["--pr-files", "x.json", "--expected", "many"],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 2);
    assert.match(result.stderr, PR_FILES_USAGE);
  }
});

const API_SRC = fileURLToPath(
  new URL("../../apps/api/fastapi/src/", import.meta.url)
);

test("every API domain package is classed high or standard, once", () => {
  const domains = readdirSync(API_SRC, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("_"))
    .map((entry) => entry.name)
    .filter((name) => name !== "auth");
  const classed = [...HIGH_API_DOMAINS, ...STANDARD_API_DOMAINS];
  assert.equal(
    new Set(classed).size,
    classed.length,
    "a domain is in both lists"
  );
  for (const domain of domains)
    assert.ok(classed.includes(domain), `unclassed API domain: ${domain}`);
  assert.ok(domains.length > 20, "the API source folder was not read");
  for (const domain of classed)
    assert.ok(domains.includes(domain), `stale API domain entry: ${domain}`);
});

test("warning, publishing and machine-secret domains are high risk", () => {
  for (const file of [
    "apps/api/fastapi/src/cap/public_router.py",
    "apps/api/fastapi/src/content_distribution/service.py",
    "apps/api/fastapi/src/wxwatch/router.py",
    "apps/api/fastapi/src/events/router.py",
    "apps/api/fastapi/src/monitoring/router.py",
    "apps/api/fastapi/src/baseline/balance_import.py",
    "apps/api/fastapi/src/janitorial/models.py",
    "apps/api/fastapi/src/utils/signing.py",
    "apps/api/fastapi/src/wxproducts/router.py",
  ])
    assert.equal(riskTier([file]).tier, "high", file);
  assert.notEqual(
    riskTier(["apps/api/fastapi/src/almanac/service.py"]).tier,
    "high"
  );
});

test("the tier list is sorted and a module missing from it defaults to high", () => {
  const names = [...HIGH_API_DOMAINS, ...STANDARD_API_DOMAINS];
  assert.equal(
    riskTier(["apps/api/fastapi/src/brand_new/router.py"]).tier,
    "high"
  );
  assert.equal(tier("apps/api/fastapi/src/almanac/service.py"), "standard");
  assert.equal(tier(MODULE_TIERS_PATH), "high");
  assert.ok(names.length > 20);
  const listed = Object.keys(
    JSON.parse(
      readFileSync(
        new URL(`../../${MODULE_TIERS_PATH}`, import.meta.url),
        "utf8"
      )
    )
  );
  assert.deepEqual(
    listed,
    [...listed].sort(),
    "module-tiers.json is not sorted"
  );
});

test("tier list changes: adding at high passes; removal passes; lowering and adding below high fail", () => {
  const base = { almanac: "standard", cap: "high" };
  const v = (head, ...refs) =>
    tierListViolations(head, ...(refs.length ? refs : [base]));
  assert.deepEqual(v({ ...base, fresh: "high" }), []);
  assert.deepEqual(v({ ...base, almanac: "high" }), []);
  assert.deepEqual(v({ almanac: "standard" }), []);
  assert.equal(v({ ...base, cap: "standard" }).length, 1);
  assert.equal(v({ ...base, fresh: "standard" }).length, 1);
});

test("with a second reference (the PR's own base) a tier raised on dev after the cut is not a lowering", () => {
  const dev = { almanac: "high", cap: "high" };
  const stagingBase = { almanac: "standard", cap: "high" };
  // Release PR: merge commit still has almanac standard, dev raised it.
  assert.deepEqual(tierListViolations(stagingBase, dev, stagingBase), []);
  // A staging-based PR that lowers a tier below both fails.
  assert.equal(
    tierListViolations(
      { almanac: "standard", cap: "standard" },
      dev,
      stagingBase
    ).length,
    1
  );
  // A new module below high is lower than every reference.
  assert.equal(
    tierListViolations({ ...stagingBase, fresh: "standard" }, dev, stagingBase)
      .length,
    1
  );
});

test("--base exits 1 and names the module when the list loosens, 0 when it grows at high", () => {
  const dir = mkdtempSync(join(tmpdir(), "risk-tier-list-"));
  const git = (...args) =>
    spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  const write = (tiers) => {
    mkdirSync(join(dir, "apps/api/fastapi"), { recursive: true });
    writeFileSync(join(dir, MODULE_TIERS_PATH), JSON.stringify(tiers));
  };
  const commit = (message) => {
    git("add", "-A");
    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.test",
      "commit",
      "-qm",
      message
    );
  };
  const run = () =>
    spawnSync("node", [SCRIPT, "--base", "base"], {
      cwd: dir,
      encoding: "utf8",
    });
  try {
    git("init", "-q");
    write({ almanac: "standard", cap: "high" });
    commit("base");
    git("tag", "base");
    write({ almanac: "standard", cap: "high", fresh: "high" });
    commit("add at high");
    const added = run();
    assert.equal(added.status, 0, added.stderr);
    assert.match(added.stdout, RISK_HIGH);
    write({ almanac: "standard", cap: "standard", fresh: "standard" });
    commit("lower");
    const lowered = run();
    assert.equal(lowered.status, 1);
    assert.match(lowered.stdout, CAP_LOWERED);
    assert.match(lowered.stdout, FRESH_BELOW);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("--compare-tiers compares two data files without git", () => {
  const dir = mkdtempSync(join(tmpdir(), "risk-tier-compare-"));
  const file = (name, tiers) => {
    const path = join(dir, name);
    writeFileSync(path, JSON.stringify(tiers));
    return path;
  };
  const run = (...files) =>
    spawnSync("node", [SCRIPT, "--compare-tiers", ...files], {
      encoding: "utf8",
    });
  try {
    const base = file("base.json", { almanac: "standard", cap: "high" });
    assert.equal(
      run(
        base,
        file("ok.json", { almanac: "standard", cap: "high", fresh: "high" })
      ).status,
      0
    );
    const bad = run(
      base,
      file("bad.json", { almanac: "standard", cap: "standard" })
    );
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, CAP_LOWERED);
    assert.equal(run(base).status, 2);
    const raised = file("raised.json", { almanac: "high", cap: "high" });
    const stale = file("stale.json", { almanac: "standard", cap: "high" });
    assert.equal(run(raised, stale, stale).status, 0);
    assert.equal(run(raised, stale).status, 1);
    assert.equal(
      run(
        raised,
        file("low.json", { almanac: "standard", cap: "standard" }),
        stale
      ).status,
      1
    );
    const garbled = join(dir, "garbled.json");
    writeFileSync(garbled, "{not json");
    assert.notEqual(run(base, garbled).status, 0);
    assert.equal(run(base, file("array.json", ["cap"])).status, 2);
    assert.equal(
      run(base, file("removed.json", { almanac: "standard" })).status,
      0
    );
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("the module tier list check runs in its own job that never runs PR code", () => {
  const workflow = readFileSync(
    new URL("../../.github/workflows/ci-web.yml", import.meta.url),
    "utf8"
  );
  const job = workflow.split("\n  tier-list:")[1]?.split("\n  guardrails:")[0];
  assert.ok(job, "ci-web.yml has no tier-list job");
  assert.ok(job.includes("ref: dev\n"));
  // No step is skipped by the PR's base (a retarget would skip it).
  for (const line of job.split("\n").filter((l) => l.trim().startsWith("if:")))
    assert.ok(!line.includes("base.ref"), `a step is skipped by base: ${line}`);
  assert.ok(!job.includes("ref: ${{ github.event.pull_request.base"));
  assert.ok(job.includes("ref=$PR_BASE_SHA"));
  // The PR-base list gates on a staging or main base and an ancestor head.
  assert.ok(job.includes('[ "$PR_BASE_REF" = staging ]'));
  assert.ok(job.includes('[ "$PR_BASE_REF" = main ]'));
  assert.ok(job.includes("compare/$HEAD_SHA...$protected"));
  assert.ok(job.includes('[ "$promotion" = true ]'));
  // Ancestry: compare/HEAD...branch is "ahead" when the head is an ancestor.
  assert.ok(job.includes('[ "$status" = identical ] || [ "$status" = ahead ]'));
  assert.ok(!job.includes("= behind ]"), "behind must not be accepted");
  assert.ok(job.includes("--compare-tiers"));
  assert.ok(job.includes("ref=$MERGE_SHA"));
  for (const forbidden of [
    "pnpm",
    "npm ",
    "ref: ${{ github.event.pull_request.head",
  ])
    assert.ok(!job.includes(forbidden), `tier-list job has ${forbidden}`);
  assert.ok(workflow.split("\n  build:")[1].includes("tier-list"));
  assert.ok(
    !workflow
      .split("\n  guardrails:")[1]
      .split("\n  drift:")[0]
      .includes("risk-tier.mjs")
  );
});

test("a missing module tier list reads as empty, so every API module is high", () => {
  const missing = () => {
    throw Object.assign(new Error("gone"), { code: "ENOENT" });
  };
  assert.deepEqual(loadModuleTiers(missing), {});
  assert.throws(
    () =>
      loadModuleTiers(() => {
        throw Object.assign(new Error("denied"), { code: "EACCES" });
      }),
    DENIED_PATTERN
  );
});

test("risk-tier.mjs still labels risk:high when run without the module tier list", () => {
  const dir = mkdtempSync(join(tmpdir(), "risk-tier-sparse-"));
  try {
    mkdirSync(join(dir, "scripts/guardrails"), { recursive: true });
    for (const name of ["risk-tier.mjs"])
      copyFileSync(
        fileURLToPath(new URL(name, import.meta.url)),
        join(dir, "scripts/guardrails", name)
      );
    const list = join(dir, "files.json");
    writeFileSync(
      list,
      JSON.stringify([
        [{ filename: "apps/api/fastapi/src/almanac/service.py" }],
      ])
    );
    const run = spawnSync(
      process.execPath,
      [
        join(dir, "scripts/guardrails/risk-tier.mjs"),
        "--pr-files",
        list,
        "--expected",
        "1",
      ],
      { cwd: dir, encoding: "utf8" }
    );
    assert.match(run.stdout, RISK_HIGH, run.stderr);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("module names are matched literally, not as regex (#3408)", () => {
  assert.equal(escapeRegExp("a.b(c)+"), String.raw`a\.b\(c\)\+`);
  const pattern = unlistedApiModulePattern(["a.b", "c(d", "x-y"]);
  // A "." in a listed name must not make "axb" look listed (standard).
  assert.equal(pattern.test("apps/api/fastapi/src/axb/f.py"), true);
  assert.equal(pattern.test("apps/api/fastapi/src/a.b/f.py"), false);
  // Metacharacters do not throw or widen the match.
  assert.equal(pattern.test("apps/api/fastapi/src/c(d/f.py"), false);
  assert.equal(pattern.test("apps/api/fastapi/src/x-y/f.py"), false);
  assert.equal(pattern.test("apps/api/fastapi/src/cd/f.py"), true);
});
