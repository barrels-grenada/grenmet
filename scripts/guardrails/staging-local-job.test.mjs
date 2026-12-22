// The "Staging journeys (local stack)" job of e2e.yml (#4367): the tests/staging
// specs against a stack built from source, on a pull request that can break one.
// Report only. Which diffs start it: scripts/ci/select-staging-journeys.test.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const SCRIPT_RUNS = /scripts\/testing\/staging-local\.sh/gu;
const SCRIPT_PIPED = /bash scripts\/testing\/staging-local\.sh 2>&1 \|/u;
const SHELL_BASH = /shell: bash/u;
const NEEDS_CHANGES = /needs: \[changes\]/u;
const IF_LINE = /^ {4}if: (.*)$/mu;
const OUTPUT_WIRED = /staging: \$\{\{ steps\.staging\.outputs\.staging \}\}/u;
const SELECTOR_CALL =
  /node scripts\/ci\/select-staging-journeys\.mjs \|\| true/u;
const SECRETS = /secrets\./u;
const TOKENS = /\bGH_TOKEN\b|github\.token/u;
const READ_ONLY = /permissions:\n {6}contents: read\n/u;
const WRITE = /: write/u;
const PR_TARGET = /pull_request_target/u;
const PULL_REQUEST_TRIGGER = /^on:\n(?: {2}#.*\n)* {2}pull_request:\n/mu;
const USES_LINE = /^\s+(?:- )?uses: (.*)$/gmu;
const SHA_PIN = /^\S+@[0-9a-f]{40}(\s|$)/u;
const JOB_TIMEOUT = /^ {4}timeout-minutes: 30$/mu;
const STEP_SPLIT = /\n {6}- name: /u;
const STEP_TIMEOUT = /timeout-minutes: \d+/u;
const UPLOAD = /upload-artifact/u;
const NO_ARTIFACT = /no artifact/u;
const RESULT_STEP = /node scripts\/ci\/staging-local-result\.mjs /u;
const RESULT_ALWAYS =
  /Say how the journeys went\n\s+timeout-minutes: 1\n\s+#.*\n\s+#.*\n\s+if: \$\{\{ !cancelled\(\) \}\}/u;
const STATUS_KEPT =
  /echo "status=\$\{PIPESTATUS\[0\]\}" >> "\$GITHUB_OUTPUT"\n\s+exit 0/u;
const JOB_CONTINUE = /^ {4}continue-on-error: true$/mu;
const STEP_CONTINUE = /^ {8}continue-on-error: true$/mu;
const RUN_LIMIT = /timeout-minutes: (\d+)/u;
const JOB_LIMIT = /^ {4}timeout-minutes: (\d+)$/mu;
const SETUP_OUTCOME = /(\w+)=\$\{\{ steps\.(\w+)\.outcome \}\}/gu;
const SET_PLUS_E = /run: \|\n\s+set \+e\n/u;
const SUMMARY_REDIRECT =
  /GITHUB_STEP_SUMMARY="\$CI_LOCAL_LOG_DIR\/skip-summary\.md" \\\n\s+bash scripts\/testing\/staging-local\.sh/u;
const MINUTES = /^ {8}timeout-minutes: (\d+)$/mu;
const STEP_ID = /^ {8}id: (\w+)$/mu;
const REQUIRE_ACCOUNT = /^ {6}STAGING_REQUIRE_ACCOUNT: "1"$/mu;
const BINDING = /ten runs in a row/u;
const FULL_DETAIL = /full detail/u;
const JOURNEYS_UNTOUCHED =
  /staging-local|staging-journeys|needs\.changes\.outputs\.staging/u;
const SMOKE_NEEDS = /needs: \[journeys\]/u;
const PHASE_LINE = /phase\(\) \{ echo "== \[\$\{SECONDS\}s\]/u;
const LOG_DIR_DEFAULT = /CI_LOCAL_LOG_DIR:-reports\/ci-local\/manual/u;
const LINE_CONTINUATION = /\\\n +/gu;
const EXERCISE_JOURNEY =
  /^export STAGING_LOCAL_DESK_STARTS_AS_EXERCISE=1\nSTAGING_TARGET=local pnpm exec playwright test /mu;
// The next job, or the comment block that introduces it.
const NEXT_JOB = /\n\n {2}#|\n {2}[a-z][a-z0-9-]*:\n/u;

const read = (path) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const workflow = read(".github/workflows/e2e.yml");

/** The text of one top-level job. */
function job(id) {
  const start = workflow.search(new RegExp(`^ {2}${id}:\\n`, "mu"));
  assert.ok(start >= 0, `${id} job`);
  const rest = workflow.slice(start + 1);
  const next = rest.search(NEXT_JOB);
  return next < 0 ? rest : rest.slice(0, next);
}
const staging = job("staging-journeys");

test("the job runs the script as it is, once", () => {
  assert.equal((staging.match(SCRIPT_RUNS) ?? []).length, 1);
  assert.match(staging, SCRIPT_PIPED);
  assert.match(staging, SHELL_BASH);
});

test("it starts only after selection, on a pull request, and fails open", () => {
  assert.match(staging, NEEDS_CHANGES);
  const condition = IF_LINE.exec(staging)?.[1] ?? "";
  assert.ok(condition.includes("!cancelled()"));
  assert.ok(condition.includes("github.event_name == 'pull_request'"));
  assert.ok(condition.includes("needs.changes.result != 'success'"));
  assert.ok(condition.includes("needs.changes.outputs.staging != 'false'"));
  // The selection job asks the one selector, and it cannot fail the job.
  const changes = job("changes");
  assert.match(changes, OUTPUT_WIRED);
  assert.match(changes, SELECTOR_CALL);
});

test("it holds no secret and no write permission", () => {
  assert.doesNotMatch(staging, SECRETS);
  assert.doesNotMatch(staging, TOKENS);
  assert.match(staging, READ_ONLY);
  assert.doesNotMatch(staging, WRITE);
  assert.doesNotMatch(workflow, PR_TARGET);
  assert.match(workflow, PULL_REQUEST_TRIGGER);
});

test("every action is pinned by commit id", () => {
  const uses = [...staging.matchAll(USES_LINE)].map((match) => match[1]);
  assert.ok(uses.length >= 5);
  for (const use of uses)
    assert.ok(use.startsWith("./") || SHA_PIN.test(use), use);
});

test("the job and its installs are bounded", () => {
  assert.match(staging, JOB_TIMEOUT);
  assert.ok(staging.includes("about ten measured runs"));
  const installs = staging
    .split(STEP_SPLIT)
    .filter(
      (step) =>
        step.includes("./.github/actions/setup-node") ||
        step.includes("install-chromium.sh")
    );
  assert.equal(installs.length, 2);
  for (const step of installs) assert.match(step, STEP_TIMEOUT, step);
});

test("it keeps no artifact: the journeys that sign in keep theirs out", () => {
  assert.doesNotMatch(staging, UPLOAD);
  assert.match(staging, NO_ARTIFACT);
});

test("it never shows as a failed check, and says PASSED, FAILED or DID NOT RUN", () => {
  // The run step keeps the script's status and ends green; the result step runs
  // after any earlier failure and writes the first line of the summary.
  assert.match(staging, STATUS_KEPT);
  // On the steps, not the job: a job's setting does not change the job's own check.
  assert.doesNotMatch(staging, JOB_CONTINUE);
  assert.match(staging, RESULT_STEP);
  assert.match(staging, RESULT_ALWAYS);
  assert.match(workflow, BINDING);
});

test("every step but the checkout and the result steps may fail without failing the job", () => {
  const steps = staging.split(STEP_SPLIT).slice(1);
  const names = [];
  for (const step of steps) {
    const name = step.split("\n")[0];
    if (
      name.startsWith("Checkout") ||
      name.startsWith("Say how") ||
      name.startsWith("Show the API")
    ) {
      continue;
    }
    names.push(name);
    assert.match(step, STEP_CONTINUE, name);
  }
  assert.ok(names.length >= 8, names.join());
});

test("the run step has a limit below the job's, and the result step names set-up outcomes", () => {
  const run = staging
    .split(STEP_SPLIT)
    .find((step) => step.includes("id: run"));
  const limit = Number(RUN_LIMIT.exec(run)?.[1]);
  assert.ok(limit > 0 && limit < Number(JOB_LIMIT.exec(staging)[1]), run);
  const named = [...staging.matchAll(SETUP_OUTCOME)];
  assert.ok(named.length >= 7);
  for (const [, , id] of named) {
    assert.ok(staging.includes(`id: ${id}`), id);
  }
  // Every set-up step that has an id is one the result step reads.
  const ids = staging
    .split(STEP_SPLIT)
    .map((step) => STEP_ID.exec(step)?.[1])
    .filter((id) => id && id !== "run");
  for (const id of ids) {
    assert.ok(
      named.some((pair) => pair[2] === id),
      `${id} is not reported`
    );
  }
});

test("the step limits add up to less than the job's limit", () => {
  const steps = staging.split(STEP_SPLIT).slice(1);
  let total = 0;
  for (const step of steps) {
    const minutes = Number(MINUTES.exec(step)?.[1]);
    assert.ok(minutes > 0, `${step.split("\n")[0]} has no limit of its own`);
    total += minutes;
  }
  const job = Number(JOB_LIMIT.exec(staging)[1]);
  assert.ok(
    total < job,
    `the steps add up to ${total} minutes, the job has ${job}`
  );
});

test("the run step ignores a failing script and keeps the skip report apart", () => {
  assert.match(staging, SET_PLUS_E);
  assert.match(staging, SUMMARY_REDIRECT);
});

test("a missing local account fails the signed-in journeys", () => {
  assert.match(staging, REQUIRE_ACCOUNT);
});

test("the log prints the full detail of the local project, and says why that is fine", () => {
  assert.match(staging, FULL_DETAIL);
});

test("it is not a required check and does not change the journeys job", () => {
  const rulesets = read("infra/github/rulesets.json");
  assert.ok(!rulesets.includes("Staging journeys (local stack)"));
  assert.doesNotMatch(job("journeys"), JOURNEYS_UNTOUCHED);
  assert.match(job("ui-smoke-comment"), SMOKE_NEEDS);
});

test("the script keeps working on a laptop and prints the time of each phase", () => {
  const script = read("scripts/testing/staging-local.sh");
  assert.match(script, PHASE_LINE);
  assert.match(script, LOG_DIR_DEFAULT);
});

test("only the warning desk uses staging to start warnings as Exercise", () => {
  const script = read("scripts/testing/staging-local.sh");
  const commands = script.replaceAll(LINE_CONTINUATION, "").split("\n");
  assert.deepEqual(
    commands.filter(
      (line) =>
        line.includes("NEXT_PUBLIC_SENTRY_ENVIRONMENT") ||
        line.includes("--filter=@barrelsgd/web-cap") ||
        line.startsWith("start_app cap ")
    ),
    [
      "NEXT_PUBLIC_SENTRY_ENVIRONMENT=staging pnpm exec turbo run build --concurrency=1 --filter=@barrelsgd/web-cap",
      "start_app cap 3010 NEXT_PUBLIC_SENTRY_ENVIRONMENT=staging",
    ]
  );
  assert.match(script, EXERCISE_JOURNEY);
});
