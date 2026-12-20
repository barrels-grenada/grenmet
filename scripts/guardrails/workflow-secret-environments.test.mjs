// A job that reads a secret must declare a branch-locked environment, so that
// someone who can dispatch an old workflow file on an old ref cannot read the
// secret (#3436). Repository-level secrets are reachable from every ref.
// Runbook: docs/operations/secrets-to-environments.md
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const WORKFLOWS = new URL("../../.github/workflows/", import.meta.url);
const JOB_START = /^ {2}([\w-]+):\s*$/u;
const JOBS_KEY = /^jobs:\s*$/u;
const TOP_KEY = /^[\w-]+:/u;
const ENVIRONMENT = /^ {4}environment:\s*(\S.*)?$/u;
const ENVIRONMENT_NAME = /^ {6}name:\s*(\S.*)$/u;
const SECRET_REF = /secrets\.([A-Za-z0-9_]+)/gu;

// Accepted at repository level. Each is read by jobs that run on pull_request
// (or by workflow_call from them), which a branch-locked environment cannot
// serve. The reasons are in docs/operations/secrets-to-environments.md.
export const ALLOWED = new Map([
  ["GITHUB_TOKEN", "issued per run, scoped by the job's permissions"],
  ["DOCKERHUB_USERNAME", "pull-request jobs log in to avoid Docker Hub limits"],
  ["DOCKERHUB_TOKEN", "pull-request jobs log in to avoid Docker Hub limits"],
  [
    "TURBO_REMOTE_CACHE_SIGNATURE_KEY",
    "CI jobs on push; blanked on pull_request",
  ],
]);

// Secrets that live in one named, branch-locked environment (#3436). A job that
// reads one must declare exactly that environment: another name could be an
// auto-created environment with no branch policy.
export const PINNED = new Map([
  ["ENVIRONMENT_SETTINGS_TOKEN", "settings-admin"],
  ["CLOUDFLARE_DRIFT_TOKEN", "cloudflare-drift"],
  ["CLOUDFLARE_DRIFT_ZONE_ID", "cloudflare-drift"],
  ["IMAGE_FIX_APP_PRIVATE_KEY", "image-fix"],
  ["STAGING_BASIC_AUTH", "staging-e2e"],
  ["STAGING_E2E_EMAIL", "staging-e2e"],
  ["STAGING_E2E_PASSWORD", "staging-e2e"],
  ["STAGING_E2E_TOTP_SECRET", "staging-e2e"],
  ["STAGING_CONTRACT_MEMBER_EMAIL", "staging-contract"],
  ["STAGING_CONTRACT_MEMBER_PASSWORD", "staging-contract"],
  ["STAGING_CONTRACT_STAFF_EMAIL", "staging-contract"],
  ["STAGING_CONTRACT_STAFF_PASSWORD", "staging-contract"],
  ["STAGING_CONTRACT_ADMIN_EMAIL", "staging-contract"],
  ["STAGING_CONTRACT_ADMIN_PASSWORD", "staging-contract"],
  ["PRODUCTION_CONTRACT_MEMBER_EMAIL", "production-contract"],
  ["PRODUCTION_CONTRACT_MEMBER_PASSWORD", "production-contract"],
  ["GHCR_MIRROR_TOKEN", "base-mirror"],
  ["SMOKESHOW_AUTH_KEY", "smokeshow"],
]);

const REQUIRE_STEP = /Require the staging secrets/u;
const REQUIRE_ACCOUNT_ENV = /STAGING_REQUIRE_ACCOUNT: "1"/u;
const STAGING_ROLES_FLAG = /--require-roles member,staff/u;
const PRODUCTION_ROLES_FLAG = /--require-roles member \\/u;
const SPEC_THROWS = /!account && requireAccount\)[\s\S]*throw new Error/u;
const CONFIG_REQUIRE_ACCOUNT =
  /requireAccount: process\.env\.STAGING_REQUIRE_ACCOUNT === "1"/u;
const IF_LINE = /^\s*if:\s*(.+)$/mu;
const PUSH_EVENT = /github\.event\.workflow_run\.event == 'push'/u;
const RUN_SUCCESS = /workflow_run\.conclusion == 'success'/u;

function jobsOf(source) {
  const jobs = [];
  let inJobs = false;
  let current = null;
  for (const line of source.split("\n")) {
    if (JOBS_KEY.test(line)) {
      inJobs = true;
      continue;
    }
    if (inJobs && TOP_KEY.test(line)) {
      inJobs = false;
    }
    if (!inJobs) {
      continue;
    }
    const start = JOB_START.exec(line);
    if (start) {
      current = {
        name: start[1],
        hasEnvironment: false,
        environment: "",
        secrets: new Set(),
      };
      jobs.push(current);
      continue;
    }
    if (!current) {
      continue;
    }
    const env = ENVIRONMENT.exec(line);
    if (env) {
      current.hasEnvironment = true;
      current.environment = env[1] ?? "";
    }
    const named = ENVIRONMENT_NAME.exec(line);
    if (named && current.hasEnvironment && !current.environment) {
      current.environment = named[1];
    }
    if (!line.trimStart().startsWith("#")) {
      for (const match of line.matchAll(SECRET_REF)) {
        current.secrets.add(match[1]);
      }
    }
  }
  return jobs;
}

test("jobs using non-allowlisted secrets declare an environment", () => {
  const offenders = [];
  for (const file of readdirSync(WORKFLOWS).filter((f) => f.endsWith(".yml"))) {
    const source = readFileSync(new URL(file, WORKFLOWS), "utf8");
    for (const job of jobsOf(source)) {
      const unlocked = [...job.secrets].filter((s) => !ALLOWED.has(s));
      if (unlocked.length > 0 && !job.hasEnvironment) {
        offenders.push(`${file} › ${job.name}: ${unlocked.join(", ")}`);
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    "Add `environment:` to these jobs, or document the secret as accepted at repository level (#3436)"
  );
});

test("pinned secrets are read only in their own environment", () => {
  const wrong = [];
  for (const file of readdirSync(WORKFLOWS).filter((f) => f.endsWith(".yml"))) {
    const source = readFileSync(new URL(file, WORKFLOWS), "utf8");
    for (const job of jobsOf(source)) {
      for (const secret of job.secrets) {
        const want = PINNED.get(secret);
        if (want && job.environment !== want) {
          wrong.push(
            `${file} › ${job.name}: ${secret} needs environment ${want}, has "${job.environment}"`
          );
        }
      }
    }
  }
  assert.deepEqual(wrong, []);
});

test("the moved secrets stay behind their environments", () => {
  const expected = {
    "staging-smoke.yml": ["smoke", "journeys"],
    "image-scan-daily.yml": ["publish"],
    "environment-settings-drift.yml": ["check"],
    "cloudflare-drift.yml": ["check"],
    "live-contract.yml": ["sweep", "production"],
    "smokeshow.yml": ["smokeshow"],
    "mirror-base-images.yml": ["mirror"],
  };
  for (const [file, names] of Object.entries(expected)) {
    const jobs = jobsOf(readFileSync(new URL(file, WORKFLOWS), "utf8"));
    for (const name of names) {
      const job = jobs.find((j) => j.name === name);
      assert.ok(job?.hasEnvironment, `${file} › ${name} needs an environment`);
    }
  }
});

test("the allowlist names only secrets that some workflow reads", () => {
  const all = readdirSync(WORKFLOWS)
    .filter((f) => f.endsWith(".yml"))
    .map((f) => readFileSync(new URL(f, WORKFLOWS), "utf8"))
    .join("\n");
  for (const name of ALLOWED.keys()) {
    assert.ok(all.includes(`secrets.${name}`), `${name} is not used; drop it`);
  }
});

test("the release gate fails closed on empty staging secrets", () => {
  const smoke = readFileSync(new URL("staging-smoke.yml", WORKFLOWS), "utf8");
  const contract = readFileSync(
    new URL("live-contract.yml", WORKFLOWS),
    "utf8"
  );
  const empty = /if \[ -z "\$\{?!?\w+\}?" \]/gu;
  assert.ok((smoke.match(empty) ?? []).length >= 2, "smoke and journeys check");
  assert.match(smoke, REQUIRE_STEP);
  assert.match(smoke, REQUIRE_ACCOUNT_ENV);
  assert.match(contract, STAGING_ROLES_FLAG);
  assert.match(contract, PRODUCTION_ROLES_FLAG);
  assert.ok(contract.includes("deployments: read"));
  const lookups = contract.match(/gh issue list/gu)?.length ?? 0;
  assert.ok(lookups >= 1, "the workflow looks up its issue");
  assert.equal(
    contract.match(/gh issue list[^\n]*--author app\/github-actions/gu)?.length,
    lookups,
    "every issue lookup filters by author on the same line"
  );
  const refStep = contract.slice(contract.indexOf("contract_ref.py"));
  const printed = refStep.indexOf('cat "$RUNNER_TEMP/contract-ref.txt" >>');
  const exited = refStep.indexOf('exit "$rc"');
  assert.ok(refStep.includes("|| rc=$?"), "the ref failure is captured");
  assert.ok(
    printed > 0 && exited > printed,
    "the ref source prints before any exit"
  );
  assert.ok(contract.includes("scripts/monitoring/contract_ref.py"));
  const spec = readFileSync(
    new URL("../../tests/staging/signed-in.spec.ts", import.meta.url),
    "utf8"
  );
  assert.match(spec, SPEC_THROWS);
  // The spec reads the requireAccount fixture; the config must derive it from
  // the release gate's STAGING_REQUIRE_ACCOUNT=1.
  const config = readFileSync(
    new URL("../../tests/staging/playwright.config.ts", import.meta.url),
    "utf8"
  );
  assert.match(config, CONFIG_REQUIRE_ACCOUNT);
});

test("smokeshow only reaches its secret from a push run", () => {
  const source = readFileSync(new URL("smokeshow.yml", WORKFLOWS), "utf8");
  // A fork pull request whose branch is named main matches `branches: [main]`.
  // Match the job's `if:` line only, so a comment cannot satisfy the test.
  const condition = source.match(IF_LINE)?.[1] ?? "";
  assert.match(condition, PUSH_EVENT);
  assert.match(condition, RUN_SUCCESS);
});
