import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { MODULE_TIERS_PATH } from "./risk-tier.mjs";

const ENV_TOKEN_CHECK = /check-environment-settings\.mjs --require-token/u;
const EXIT_ZERO = /exit 0/u;
const SKIPPING = /skipping/u;
const NO_CACHE_TOKEN =
  /github\.event_name != 'pull_request' && github\.event_name != 'merge_group'/u;
const GROUP_LINE = /^ {2}group: (.*)$/mu;
const PR_NUMBER_REF = /pull_request\.number/u;
const ACTION_LABELED = /action == 'labeled'/u;
const ACTION_UNLABELED = /action == 'unlabeled'/u;
const LABEL_OR_CODE = /&& 'label' \|\| 'code'/u;
const CANCEL_TRUE = /^ {2}cancel-in-progress: true$/mu;

const GHCR_BASE_IMAGE =
  /image: ghcr\.io\/(?:marcus100|barrels-grenada)\/base\//u;
const DEPLOY_WORKFLOW_NAME = /deploy|promot|release|pipeline|smoke/iu;
const MONTHLY_DRILL_SCHEDULE = /schedule:\n\s+- cron: "30 5 1 \* \*"/u;
const RAW_ENVIRONMENT_INPUT = /\$\{\{ inputs\.environment \}\}/u;
const UNTRUSTED_TRIGGERS = /pull_request|workflow_run|workflow_call/u;
// A literal GitHub expression, not a JavaScript template.
const PR_ONLY_CANCEL = `cancel-in-progress: \${{ github.event_name == 'pull_request' }}`;

const readWorkflow = (name) =>
  readFileSync(
    new URL(`../../.github/workflows/${name}`, import.meta.url),
    "utf8"
  );
const webSource = readWorkflow("ci-web.yml");
const webGate = webSource
  .split("node --input-type=module <<'JS'\n")[1]
  .split("          JS")[0];
const apiGate = readWorkflow("ci-api.yml")
  .split("      - name: Check all jobs")[1]
  .split("        run: |\n")[1];
const needsExpression =
  /\$\{\{ needs\.([a-z-]+)\.(result|outputs\.api|outputs\.surface|outputs\.python|outputs\.collectors) \}\}/gu;

function webResults(selected = true) {
  return Object.fromEntries(
    [
      "image-selection",
      "biome",
      "type-check",
      "peer-check",
      "guardrails",
      "drift",
      "tests",
      "gaa-admin-tests",
      "container-smoke",
      "storage-integration",
      "weather-images",
    ].map((name) => [
      name,
      {
        result: "success",
        outputs: {
          web: selected ? '[{"app":"auth"}]' : "[]",
          weather: selected ? '[{"name":"surface"}]' : "[]",
          webtests: selected ? "true" : "false",
          storage: selected ? "true" : "false",
        },
      },
    ])
  );
}
function runWeb(results, event = "pull_request") {
  return spawnSync(process.execPath, ["--input-type=module"], {
    encoding: "utf8",
    input: webGate,
    env: {
      ...process.env,
      GITHUB_EVENT_NAME: event,
      RESULTS: JSON.stringify(results),
    },
  });
}

const RISK_JOB_NAME = /^ {4}name: Apply risk tier$/mu;
const NO_PERMISSIONS = /^permissions: \{\}$/mu;
const NO_SECRETS_OR_PR = /secrets\.|pull_request|checkout/u;
const MERGE_GROUP_TRIGGER = /^\s*merge_group:/mu;
const ARMED_CHECK = /armed: !queued && Boolean\(pull\.autoMergeRequest\)/u;
const DISABLE_AUTO = /--disable-auto/u;

test("cancelled dependency explains recovery", () => {
  const jobs = webResults();
  jobs.biome.result = "cancelled";
  jobs["type-check"].result = "cancelled";
  const { status, stdout } = runWeb(jobs);
  assert.equal(status, 1);
  for (const name of ["biome", "type-check"]) {
    const annotation = stdout
      .split("\n")
      .find((line) => line.startsWith(`::error::${name} was cancelled.`));
    assert.ok(annotation?.includes("Wait for any active PR run"));
    assert.ok(annotation.includes("rerun all jobs in the latest PR run"));
  }
  const push = runWeb(jobs, "push");
  assert.equal(push.status, 1);
  assert.ok(push.stdout.includes("::error::biome was cancelled."));
  assert.ok(!push.stdout.includes("PR run"));
});

test("lint failure has no cancellation advice", () => {
  const jobs = webResults();
  jobs.biome.result = "failure";
  const { status, stdout, stderr } = runWeb(jobs);
  assert.equal(status, 1);
  assert.equal(stderr.trim(), "biome: failure");
  assert.equal(stdout, "");
});

test("intentional skips still pass", () => {
  assert.equal(runWeb(webResults()).status, 0);
  const omitted = webResults(false);
  omitted["container-smoke"].result = "skipped";
  omitted["weather-images"].result = "skipped";
  for (const name of ["tests", "gaa-admin-tests", "storage-integration"])
    omitted[name].result = "skipped";
  const { status, stdout, stderr } = runWeb(omitted);
  assert.equal(status, 0);
  assert.equal(stdout + stderr, "");
});

test("web gate rejects unexpected skips and failures", () => {
  const omitted = webResults(false);
  omitted.tests.result = "failure";
  assert.notEqual(runWeb(omitted).status, 0);
  omitted.tests.result = "skipped";
  omitted["image-selection"].result = "failure";
  assert.notEqual(runWeb(omitted).status, 0);
  for (const name of Object.keys(webResults())) {
    for (const result of ["failure", "cancelled", "skipped"]) {
      const jobs = webResults();
      jobs[name].result = result;
      assert.notEqual(runWeb(jobs).status, 0, `${name}: ${result}`);
    }
  }
});

test("API gate permits only intentionally omitted checks", () => {
  const run = (
    overrides = {},
    selected = "true",
    surface = selected,
    suites = {}
  ) => {
    const script = apiGate.replace(needsExpression, (_match, name, field) => {
      if (field === "outputs.api") return selected;
      if (field === "outputs.surface") return surface;
      if (field === "outputs.python") return suites.python ?? "true";
      if (field === "outputs.collectors") return suites.collectors ?? "true";
      return overrides[name] ?? "success";
    });
    return spawnSync("bash", ["-e"], { input: script }).status;
  };
  const optional = new Set(["docker", "surface"]);
  assert.equal(run(), 0);
  assert.equal(run({ docker: "skipped" }, "false", "true"), 0);
  assert.notEqual(run({ docker: "skipped" }), 0);
  assert.equal(run({ surface: "skipped" }, "true", "false"), 0);
  assert.notEqual(run({ surface: "skipped" }), 0);
  // A selected SURFACE run must pass even when the API image is not selected.
  for (const result of ["failure", "cancelled", "skipped"])
    assert.notEqual(run({ surface: result }, "false", "true"), 0, result);
  for (const job of [
    "image-selection",
    "quality",
    "security",
    "test",
    "collectors",
    "docker",
    "surface",
    "docs",
  ])
    for (const result of ["failure", "cancelled", "skipped"])
      if (!optional.has(job) || result !== "skipped")
        assert.notEqual(
          run({ [job]: result }, "false"),
          0,
          `${job}: ${result}`
        );
  // Unselected suites may be skipped, but a failure still blocks.
  const python = ["quality", "security", "docs"];
  const unselected = { python: "false", collectors: "false" };
  const skipped = Object.fromEntries(
    [...python, "collectors"].map((job) => [job, "skipped"])
  );
  assert.equal(run(skipped, "true", "true", unselected), 0);
  for (const job of [...python, "collectors"])
    assert.notEqual(
      run({ ...skipped, [job]: "failure" }, "true", "true", unselected),
      0,
      job
    );
  assert.notEqual(
    run({ quality: "skipped" }, "true", "true", { collectors: "false" }),
    0
  );
  assert.notEqual(
    run({ collectors: "skipped" }, "true", "true", { python: "false" }),
    0
  );
});

const SURFACE_DB_IMAGE =
  /image: (timescale\/timescaledb-ha:\S+@sha256:[0-9a-f]{64})/u;
const ACTION_REF = /uses: ([^\s#]+)/gu;
const PINNED_ACTION = /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/u;

test("SURFACE CI builds without publishing, on the deployed database image", () => {
  const source = readWorkflow("ci-surface.yml");
  const compose = readFileSync(
    new URL("../../surface/docker-compose.yml", import.meta.url),
    "utf8"
  );
  assert.equal(
    source.match(SURFACE_DB_IMAGE)?.[1],
    compose.match(SURFACE_DB_IMAGE)?.[1],
    "ci-surface.yml must test against surface/docker-compose.yml's database image"
  );
  for (const [, ref] of source.matchAll(ACTION_REF))
    assert.match(ref, PINNED_ACTION, `pin ${ref} by full commit SHA`);
  const login = source.indexOf("- name: Log in to Docker Hub for base images");
  const build = source.indexOf("docker build ");
  assert.ok(login > 0 && login < build, "authenticate before pulling bases");
  assert.ok(
    source
      .slice(login, build)
      .includes(
        "github.event.pull_request.head.repo.full_name == github.repository"
      )
  );
  for (const forbidden of ["push: true", "docker push", "packages: write"])
    assert.ok(!source.includes(forbidden), forbidden);
  for (const command of [
    "manage.py check --fail-level WARNING",
    "manage.py check --deploy",
    "manage.py makemigrations --check --dry-run",
    "manage.py test --noinput",
  ])
    assert.ok(source.includes(command), command);
  const caller = readWorkflow("ci-api.yml").split("\n  surface:\n")[1];
  assert.ok(caller, "ci-api.yml must call the SURFACE workflow");
  assert.ok(
    caller.includes("if: needs.image-selection.outputs.surface == 'true'")
  );
  assert.ok(caller.includes("uses: ./.github/workflows/ci-surface.yml"));
});

test("publishing follows successful smoke verification on the same builder", () => {
  for (const workflow of ["build-api-image.yml", "build-web-images.yml"]) {
    const source = readWorkflow(workflow);
    const verify = source.indexOf("- name: Build image for verification");
    const smoke = source.indexOf("- name: Smoke-test image before publishing");
    const publish = source.indexOf(
      "- name: Publish verified image from builder cache"
    );
    assert.ok(verify > 0 && smoke > verify && publish > smoke);
    const steps = source.slice(
      verify,
      source.indexOf("- name: Upload", publish)
    );
    assert.ok(!steps.includes("continue-on-error:"));
    assert.ok(!steps.includes("if:"));
    assert.ok(!steps.includes("setup-buildx-action"));
    assert.ok(source.slice(verify, smoke).includes("load: true"));
    assert.ok(source.slice(publish).includes("push: true"));
  }
});

test("deployment promotes verified dev images without rebuilding or cancellation", () => {
  for (const workflow of ["pipeline-staging.yml", "pipeline-prod.yml"]) {
    const source = readWorkflow(workflow);
    const deploy = source.split("\n  deploy:\n")[1].split(NEXT_JOB)[0];
    // Staging also waits for the rescan of the promoted digests (issue #1142).
    const needs =
      workflow === "pipeline-staging.yml"
        ? "needs: [release-scope, promote, scan]"
        : "needs: [release-scope, promote]";
    assert.ok(deploy.includes(needs), workflow);
    assert.ok(
      deploy.includes("image_digests:") &&
        deploy.includes("needs.promote.outputs.digests"),
      workflow
    );
    assert.ok(source.includes("cancel-in-progress: false"));
    // Build once (issue #1019): promotion never builds or re-runs CI.
    for (const forbidden of [
      "build-api-image.yml",
      "build-web-images.yml",
      "ci-api.yml",
      "ci-web.yml",
      "build-weather-images.yml",
      "deploy-weather.yml",
    ])
      assert.equal(
        source.includes(forbidden),
        false,
        `${workflow}: ${forbidden}`
      );
    assert.ok(
      source.includes("node scripts/ci/promote-images.mjs promote "),
      workflow
    );
  }
  const dev = readWorkflow("dev-images.yml");
  assert.ok(dev.includes("uses: ./.github/workflows/build-api-image.yml"));
  assert.ok(dev.includes("uses: ./.github/workflows/build-web-images.yml"));
  assert.ok(dev.includes("cancel-in-progress: false"));
});

const NEXT_JOB = /\n {2}[a-z][a-z-]*:/u;
const REGISTRY_READ = /\n {6}packages: read\n/u;
const REGISTRY_WRITE = /packages: write/u;

test("only promotion jobs can write to the registry, and deploy only reads", () => {
  for (const pipeline of ["pipeline-staging.yml", "pipeline-prod.yml"]) {
    const source = readWorkflow(pipeline);
    const deploy = source.split("\n  deploy:\n")[1]?.split(NEXT_JOB)[0];
    assert.ok(deploy, `${pipeline}: missing deploy`);
    assert.match(deploy, REGISTRY_READ, `${pipeline}: deploy reads images`);
    assert.doesNotMatch(
      deploy,
      REGISTRY_WRITE,
      `${pipeline}: deploy must not publish`
    );
  }
});

const DOCKERHUB_USERNAME = /username: \$\{\{ secrets\.DOCKERHUB_USERNAME \}\}/u;
const DOCKERHUB_TOKEN = /password: \$\{\{ secrets\.DOCKERHUB_TOKEN \}\}/u;
const BUILDX_STEP =
  /\n {6}- (?:name: Set up Docker Buildx\n {8}uses: |uses: )docker\/setup-buildx-action@/u;

test("every CI and release builder authenticates before pulling the BuildKit image", () => {
  for (const workflow of [
    "ci-api.yml",
    "ci-web.yml",
    "build-api-image.yml",
    "build-web-images.yml",
    "build-weather-images.yml",
  ]) {
    const jobs = readWorkflow(workflow).split(NEXT_JOB);
    let builders = 0;
    for (const job of jobs) {
      const setup = job.search(BUILDX_STEP);
      if (setup < 0) continue;
      builders += 1;
      const login = job.indexOf("- name: Log in to Docker Hub for base images");
      assert.ok(
        login >= 0 && login < setup,
        `${workflow}: authenticate before Buildx`
      );
      const block = job.slice(login, setup);
      assert.ok(block.includes("registry: docker.io"), workflow);
      assert.match(block, DOCKERHUB_USERNAME, workflow);
      assert.match(block, DOCKERHUB_TOKEN, workflow);
      assert.ok(!block.includes("continue-on-error:"), workflow);
      if (workflow.startsWith("ci-")) {
        assert.ok(
          block.includes("github.actor != 'dependabot[bot]'"),
          workflow
        );
        assert.ok(
          block.includes(
            "github.event.pull_request.head.repo.full_name == github.repository"
          ),
          workflow
        );
      }
    }
    assert.equal(builders, workflow === "ci-web.yml" ? 2 : 1, workflow);
  }
});

test("database services pull the public GHCR mirror and carry no Docker Hub login", () => {
  for (const workflow of ["ci-api.yml", "ci-web.yml"]) {
    const source = readWorkflow(workflow);
    const services = source
      .split("    services:\n")[1]
      ?.split("    steps:\n")[0];
    assert.ok(services, workflow);
    assert.match(services, GHCR_BASE_IMAGE, workflow);
    assert.ok(!services.includes("credentials:"), workflow);
    assert.doesNotMatch(services, DOCKERHUB_USERNAME, workflow);
  }
});

test("promotion jobs are ref-guarded and refuse an empty digest list", () => {
  const staging = readWorkflow("pipeline-staging.yml");
  const prod = readWorkflow("pipeline-prod.yml");
  const stagingPromote = staging.split("\n  promote:\n")[1].split(NEXT_JOB)[0];
  const prodPromote = prod.split("\n  promote:\n")[1].split(NEXT_JOB)[0];
  assert.ok(stagingPromote.includes("if: github.ref == 'refs/heads/staging'"));
  assert.ok(prodPromote.includes("github.event_name == 'release'"));
  assert.ok(prodPromote.includes("startsWith(github.ref, 'refs/tags/v')"));
  for (const source of [staging, prod]) {
    assert.ok(source.includes("Require promoted digests"));
    assert.ok(source.includes("needs.promote.outputs.digests != ''"));
  }
});

test("the dev image dispatch only builds commits that are on dev", () => {
  const dev = readWorkflow("dev-images.yml");
  assert.ok(dev.includes("git merge-base --is-ancestor"));
  assert.ok(dev.includes("origin/dev"));
});

const RELEASE_REF = /ref: \$\{\{ needs\.heads\.outputs\.ref \}\}/u;
const DISPATCHED_SHA = /ref: \$\{\{ github\.sha \}\}/u;

test("the restore drill runs its script from the dispatched ref, not the release tag", () => {
  const drill = readWorkflow("restore-drill.yml");
  // The release checkout stays: its commit selects the API image to test.
  assert.match(drill, RELEASE_REF);
  // The tooling comes from the commit the workflow was dispatched on, so a fix to the
  // drill can be tried before the next release.
  assert.match(drill, DISPATCHED_SHA);
  assert.ok(drill.includes("path: drill-tooling"));
  assert.ok(
    drill.includes("python3 drill-tooling/scripts/production/restore-drill.py")
  );
  assert.ok(!drill.includes("python3 scripts/production/restore-drill.py"));
});

test("the restore drill runs monthly with production defaults and reports a failed scheduled run", () => {
  const drill = readWorkflow("restore-drill.yml");
  assert.match(drill, MONTHLY_DRILL_SCHEDULE);
  // A scheduled run has no inputs, so each one needs a default.
  assert.ok(drill.includes("inputs.environment || 'production'"));
  assert.ok(
    drill.includes(
      "inputs.postgres_image || 'postgres:18@sha256:b9f6b8ff03b62f3cfd9d9ba3fe56226a9991c79d3fb46fd46536263bf02be553'"
    )
  );
  assert.ok(drill.includes("inputs.api_check || false"));
  assert.ok(!RAW_ENVIRONMENT_INPUT.test(drill));
  // The self-hosted production runner is reachable only from a schedule or a manual
  // dispatch, never from a pull request or another workflow.
  const triggers = drill.split("\npermissions:")[0];
  assert.ok(!UNTRUSTED_TRIGGERS.test(triggers));
  // The issue is opened from a hosted runner, never the production runner.
  const report = drill.split("  report-failure:")[1] ?? "";
  assert.ok(report.includes("runs-on: ubuntu-latest"));
  assert.ok(report.includes("github.event_name == 'schedule'"));
  assert.ok(report.includes("issues: write"));
  const hosted = drill.split("  report-failure:")[0];
  assert.ok(!hosted.includes("issues: write"));
});

test("auto re-run covers CI and image builds only, with no code from the failed run", () => {
  const source = readWorkflow("auto-rerun.yml");
  const watched =
    source.split("    workflows:\n")[1]?.split("    types:")[0] ?? "";
  assert.ok(watched.includes("- CI\n"));
  assert.doesNotMatch(watched, DEPLOY_WORKFLOW_NAME);
  assert.ok(source.includes("actions: write"));
  assert.ok(!source.includes("pull_request_target"));
  assert.ok(!source.includes("workflow_run.head_branch"));
  assert.ok(!source.includes("workflow_run.head_sha"));
});

const APP_TOKEN_STEP = "      - name: Create GitHub App token";
const PUSH_STEP = "      - name: Push the branch and open the pull request";
const APP_TOKEN_USE = /steps\.app-token\.outputs\.token/gu;
const ANY_SCRIPT = /\bnode\s/u;
const BRANCH_SCRIPT = /\bnode (?:scripts|work)\//u;
const PRISTINE_SCRIPT = /\bnode (?:pristine\/scripts|"\$tool")/u;
const PERSIST_FALSE = /persist-credentials: false/gu;
const CHECKOUT = /actions\/checkout@/gu;

test("daily image scan keeps the fix App token away from repository scripts", () => {
  const source = readWorkflow("image-scan-daily.yml");
  const fix = source.split("\n  fix:\n")[1].split("\n  publish:\n")[0];
  const publish = source.split("\n  publish:\n")[1];
  // Scripts run only in the fix job, only from the pristine dev checkout, and
  // edit the second checkout through IMAGE_PATCH_ROOT (#2622).
  assert.match(fix, PRISTINE_SCRIPT);
  assert.ok(!BRANCH_SCRIPT.test(fix));
  assert.ok(fix.includes("IMAGE_PATCH_ROOT"));
  assert.ok(!fix.includes("app-token"));
  assert.ok(!fix.includes("IMAGE_FIX_APP_PRIVATE_KEY"));
  // An open fix PR is reused only from this repository and the App's author.
  assert.ok(fix.includes(".isCrossRepository == false"));
  assert.ok(fix.includes('.author.login == ("app/" + env.APP_SLUG)'));
  // The publish job runs no script, validates the fix job's outputs and turns
  // hooks off before the token exists.
  assert.ok(!ANY_SCRIPT.test(publish));
  const beforeToken = publish.split(APP_TOKEN_STEP)[0];
  assert.ok(beforeToken.includes("Validate the fix job's outputs"));
  assert.ok(beforeToken.includes("core.hooksPath /dev/null"));
  // The token is limited to what the last step needs.
  const tokenStep = publish.split(APP_TOKEN_STEP)[1].split(PUSH_STEP)[0];
  assert.ok(tokenStep.includes("permission-contents: write"));
  assert.ok(tokenStep.includes("permission-pull-requests: write"));
  // Issues: write lets the push step comment on the factory-landed issue (#2622).
  assert.ok(tokenStep.includes("permission-issues: write"));
  assert.ok(!tokenStep.includes("permission-workflows"));
  assert.equal(publish.match(APP_TOKEN_USE).length, 1);
  assert.equal(source.match(APP_TOKEN_USE).length, 1);
  // No checkout persists credentials.
  assert.equal(
    source.match(PERSIST_FALSE).length,
    source.match(CHECKOUT).length
  );
});

test("a dev push never cancels an earlier dev CI run (#1227)", () => {
  // Promotion reuses images built on earlier dev commits and requires their CI
  // Success; a cancelled dev run would block the staging deploy.
  for (const name of ["ci-api.yml", "ci-web.yml", "ci-api-client.yml"]) {
    const source = readWorkflow(name);
    const block = source.split("\nconcurrency:")[1]?.split("\n\n")[0] ?? "";
    assert.ok(
      block.includes("github.event.pull_request.number || github.run_id"),
      `${name}: dev pushes need their own concurrency group`
    );
    assert.ok(
      block.includes(PR_ONLY_CANCEL),
      `${name}: only pull requests cancel superseded runs`
    );
    assert.equal(block.includes("refs/heads/dev"), false, name);
  }
});

const BASE_SHA_CHECKOUT =
  /\n {10}ref: \$\{\{ github\.event\.pull_request\.base\.sha \}\}\n/u;
const EXPECTED_COUNT = /--expected "\$\{CHANGED_FILES:-0\}"/u;
const CLOSED_PR_TRIGGER =
  /pull_request:\n {4}types: \[closed\]\n {4}branches: \[dev\]/u;
// No ${{ }} of the body, no API lookup of the PR, no checkout of its head.
const BODY_OR_HEAD = /pull_request\.body|\/pulls|pull_request\.head|head_ref/u;
const RAW_JQ_LINES = /\/files[^\n]*--jq|grep -c/u;
const PR_HEAD_REFERENCE = /pull_request\.head|head_ref|refs\/pull\//u;
const TRAILER_STEP =
  /if: github\.event_name == 'pull_request' && github\.event\.pull_request\.base\.ref == 'dev'\n[\s\S]*?node scripts\/guardrails\/check-commit-trailers\.mjs --base "\$base" --head "\$HEAD_SHA"/u;

test("the risk label job never checks out or runs pull request code", () => {
  // pull_request_target has a write token: only the base commit's scripts may
  // run, and the PR's files arrive as names from the REST API.
  const source = readWorkflow("labeler.yml");
  assert.ok(source.includes("pull_request_target:"));
  const risk = source.split("\n  risk:\n")[1] ?? "";
  assert.match(risk, BASE_SHA_CHECKOUT);
  assert.ok(risk.includes("persist-credentials: false"));
  // The file list stays JSON until node parses it: raw `--jq` lines would let
  // a file name with a newline pad the count that guards the 3,000-file cap.
  assert.ok(risk.includes("gh api --paginate --slurp"));
  assert.ok(risk.includes("node scripts/guardrails/risk-tier.mjs --pr-files"));
  assert.match(risk, EXPECTED_COUNT);
  assert.doesNotMatch(risk, RAW_JQ_LINES);
  assert.doesNotMatch(source, PR_HEAD_REFERENCE);
  assert.equal(source.match(CHECKOUT)?.length, 1);
  for (const label of ["risk:low", "risk:standard", "risk:high"])
    assert.ok(risk.includes(label), label);
});

test("the risk label job's sparse checkout holds every file risk-tier.mjs reads", () => {
  const risk = readWorkflow("labeler.yml").split("\n  risk:\n")[1] ?? "";
  const block = risk.split("sparse-checkout: |\n")[1] ?? "";
  const paths = block
    .split("\n")
    .map((line) => line.trim())
    .slice(
      0,
      block.split("\n").findIndex((line) => !line.trim() || line.includes(":"))
    )
    .filter(Boolean);
  assert.ok(paths.includes("scripts/guardrails"), paths.join(","));
  assert.ok(paths.includes(MODULE_TIERS_PATH), paths.join(","));
});

test("PRs into dev fail on a co-author trailer in the guardrails job", () => {
  const guardrails = webSource
    .split("\n  guardrails:\n")[1]
    .split("\n  drift:\n")[0];
  assert.match(guardrails, TRAILER_STEP);
});

test("issues close from the PR body at merge, never a refetched or interpolated one", () => {
  const source = readWorkflow("close-issues-on-dev.yml");
  assert.match(source, CLOSED_PR_TRIGGER);
  assert.ok(
    source.includes(
      "if: github.event_name == 'push' || github.event.pull_request.merged == true"
    )
  );
  assert.ok(source.includes('close-issues-on-dev.mjs "$GITHUB_EVENT_PATH"'));
  assert.doesNotMatch(source, BODY_OR_HEAD);
  assert.equal(source.includes("pull-requests:"), false);
  assert.ok(source.includes("persist-credentials: false"));
});

/** A GitHub Actions expression as it appears in a workflow file. */
const expression = (body) => `\${{ ${body} }}`;

test("automatic rollback is opt-in, runs only after a failed deploy and never publishes images", () => {
  const prod = readWorkflow("pipeline-prod.yml");
  const rollback = prod.split("\n  rollback:\n")[1]?.split(NEXT_JOB)[0];
  assert.ok(rollback, "pipeline-prod.yml: missing rollback job");
  assert.ok(rollback.includes("vars.AUTO_ROLLBACK_ENABLED == 'true'"));
  assert.ok(rollback.includes("needs.deploy.result == 'failure'"));
  assert.ok(rollback.includes("runs-on: ubuntu-latest"));
  assert.ok(rollback.includes("node scripts/ci/rollback-decision.mjs decide"));
  assert.ok(
    rollback.includes(
      `FAILED_PHASE: ${expression("needs.deploy.outputs.failed_phase")}`
    )
  );
  // The rollback goes through Deploy on the previous tag, so the production
  // environment's reviewer and validate-ref still apply.
  assert.ok(rollback.includes("gh workflow run deploy.yml"));
  assert.ok(rollback.includes('--ref "$PREVIOUS_TAG"'));
  assert.ok(rollback.includes("--label incident"));
  // The marker that stops a second rollback is written before the dispatch.
  assert.ok(
    rollback.indexOf("auto-rollback-dispatched:") <
      rollback.indexOf("gh workflow run deploy.yml")
  );
  assert.doesNotMatch(rollback, REGISTRY_WRITE);
  assert.ok(!rollback.includes("promote-images.mjs"));
  assert.ok(!rollback.includes("environment:\n"));
  // Every failed deploy is reported: no decision skips the incident or report.
  assert.ok(!rollback.includes("skip"));
  assert.ok(
    rollback
      .split("- name: Report the outcome")[1]
      ?.includes(`if: ${expression("always()")}`)
  );
  // The decision reads which earlier releases production accepted, so the
  // read-only registry login comes first.
  assert.ok(
    rollback.indexOf("Log in to GitHub Container Registry") <
      rollback.indexOf("- name: Decide")
  );
  // Only the Actions bot's marker counts, and the dispatched run is found by the
  // bot's identity and the previous commit, not just by time.
  for (const login of [
    "github-actions",
    "app/github-actions",
    "github-actions[bot]",
  ])
    assert.ok(rollback.includes(`.author.login == "${login}"`), login);
  assert.ok(rollback.includes('.actor.login == \\"github-actions[bot]\\"'));
  assert.ok(rollback.includes("-2 minutes"));
  // An unfinished rollback run is cancelled whenever the job did not see it pass.
  const cancel = rollback.split(
    "- name: Cancel an unfinished rollback deploy"
  )[1];
  assert.ok(cancel, "rollback: missing cancel step");
  assert.ok(cancel.includes("always()"));
  assert.ok(cancel.includes("steps.watch.outcome != 'success'"));
  assert.ok(cancel.includes('gh run cancel "$RUN_ID"'));
  // Only a run still waiting for approval is cancelled; an approved, deploying
  // run is left alone and reported, and so is a failed cancel.
  assert.ok(cancel.includes("waiting | queued | requested | pending)"));
  assert.ok(cancel.includes("rollback_run=still-running"));
  assert.ok(cancel.includes("rollback_run=cancel-failed"));
  assert.ok(!cancel.includes("in_progress)"));
  assert.ok(
    rollback.indexOf("Cancel an unfinished rollback deploy") <
      rollback.indexOf("- name: Report the outcome")
  );
  // latest and the release tag still move only after a successful deploy.
  const publish = prod.split("\n  publish-tags:\n")[1].split(NEXT_JOB)[0];
  assert.ok(publish.includes("needs: [promote, deploy]"));
  assert.ok(!publish.includes("if:"));
  // Deploy reports the failed core.sh phase to its caller.
  const deploy = readWorkflow("deploy.yml");
  assert.ok(
    deploy.includes(`value: ${expression("jobs.deploy.outputs.failed_phase")}`)
  );
  assert.ok(
    deploy.includes(
      `failed_phase: ${expression("steps.core.outputs.failed_phase")}`
    )
  );
});

test("an automatic rollback carries the failed commit and core.sh refuses a stale one before any change", () => {
  const prod = readWorkflow("pipeline-prod.yml");
  const rollback = prod.split("\n  rollback:\n")[1]?.split(NEXT_JOB)[0] ?? "";
  const dispatch = rollback.split("- name: Redeploy the previous release")[1];
  assert.ok(dispatch, "rollback: missing dispatch step");
  assert.ok(dispatch.includes(`FAILED_SHA: ${expression("github.sha")}`));
  assert.ok(dispatch.includes('-f "expected_current_sha=$FAILED_SHA"'));
  // Deploy declares the input for both triggers and hands it to core.sh; a manual
  // deploy leaves it empty, which skips the guard.
  const deploy = readWorkflow("deploy.yml");
  assert.equal(deploy.split("\n      expected_current_sha:\n").length - 1, 2);
  for (const block of deploy.split("\n      expected_current_sha:\n").slice(1))
    assert.ok(
      block.startsWith("        description:") && block.includes('default: ""')
    );
  assert.ok(
    deploy.includes(
      `EXPECTED_CURRENT_SHA: ${expression("inputs.expected_current_sha")}`
    )
  );
  // core.sh checks what production runs before it touches anything.
  const core = readFileSync(
    new URL("../production/core.sh", import.meta.url),
    "utf8"
  );
  const guard = core.indexOf('EXPECTED_CURRENT_SHA:-}" ]]; then');
  assert.ok(guard > 0, "core.sh: missing stale-rollback guard");
  for (const change of [
    "# Never act on unfinished-rollout records",
    "phase render-config",
    "phase auth",
    "phase disk",
    "phase migrations",
  ])
    assert.ok(guard < core.indexOf(change), change);
  assert.ok(core.indexOf("trap finish EXIT") < guard);
  assert.ok(
    core.slice(guard).includes("this rollback is stale and was not applied")
  );
});

// Column 0, and either `{}` or a mapping whose first entry is indented;
// never the write-all or read-all shorthand.
const EMPTY_PERMISSIONS = /^permissions:[ \t]*\{\}[ \t]*(?:#.*)?$/mu;
const MAPPING_PERMISSIONS = /^permissions:[ \t]*(?:#.*)?\r?\n[ \t]+[a-z-]+:/mu;
const hasSafePermissions = (source) =>
  EMPTY_PERMISSIONS.test(source) || MAPPING_PERMISSIONS.test(source);

test("every workflow declares top-level permissions (#2372)", () => {
  const names = readdirSync(
    new URL("../../.github/workflows/", import.meta.url)
  ).filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"));
  assert.ok(names.length > 0);
  const missing = names.filter(
    (name) => !hasSafePermissions(readWorkflow(name))
  );
  assert.deepEqual(missing, [], "add a least-privilege permissions: block");
});

test("environment drift check fails, never skips, without its token (#2372)", () => {
  const workflow = readWorkflow("environment-settings-drift.yml");
  assert.match(workflow, ENV_TOKEN_CHECK);
  assert.doesNotMatch(workflow, EXIT_ZERO);
  assert.doesNotMatch(workflow, SKIPPING);
});

test("permissions guardrail rejects shorthand and misplaced blocks (#2372)", () => {
  assert.equal(hasSafePermissions("permissions: write-all\njobs:\n"), false);
  assert.equal(hasSafePermissions("permissions: read-all\njobs:\n"), false);
  assert.equal(
    hasSafePermissions("jobs:\n  permissions:\n    contents: read\n"),
    false
  );
  assert.equal(hasSafePermissions("permissions:\n  contents: read\n"), true);
  assert.equal(hasSafePermissions("permissions: {}\n"), true);
});

test("the Turbo remote cache token is never exchanged for a pull request or a merge group (#3268)", () => {
  const source = readFileSync(".github/actions/setup-node/action.yml", "utf8");
  assert.match(source, NO_CACHE_TOKEN);
});

test("web, api and api-client CI run on the merge queue's merge_group event (#3268)", () => {
  for (const name of ["ci-web.yml", "ci-api.yml", "ci-api-client.yml"])
    assert.match(readWorkflow(name), MERGE_GROUP_TRIGGER, name);
});

test("every required check dev's queue waits on is reported for merge_group (#3268)", () => {
  // "Apply risk tier" runs on pull_request_target only; without this file a
  // queue entry would wait on it until the timeout.
  const text = readWorkflow("risk-merge-group.yml");
  assert.match(text, MERGE_GROUP_TRIGGER);
  assert.match(text, RISK_JOB_NAME);
  assert.match(text, NO_PERMISSIONS);
  assert.doesNotMatch(text, NO_SECRETS_OR_PR);
});

test("land.mjs refuses a PR armed for auto-merge but not queued (#3268)", () => {
  const source = readFileSync("scripts/agents/land.mjs", "utf8");
  assert.match(source, ARMED_CHECK);
  assert.match(source, DISABLE_AUTO);
});

test("a label edit never cancels the API breaking-changes run for a push (#3146)", () => {
  const workflow = readWorkflow("api-breaking-changes.yml");
  const group = GROUP_LINE.exec(workflow)?.[1] ?? "";
  assert.match(group, PR_NUMBER_REF);
  assert.match(group, ACTION_LABELED);
  assert.match(group, ACTION_UNLABELED);
  assert.match(group, LABEL_OR_CODE);
  assert.match(workflow, CANCEL_TRUE);
});

// Runs the labeler's risk step with fake gh and node on PATH and returns the
// labels it applied.
function runRiskStep(
  nodeScript,
  { filesFail = false, labelsFail = false } = {}
) {
  const risk = readWorkflow("labeler.yml").split("\n  risk:\n")[1] ?? "";
  const run = risk
    .split("        run: |\n")[1]
    .split("\n")
    .map((line) => line.slice(10))
    .join("\n");
  const dir = mkdtempSync(join(tmpdir(), "labeler-"));
  const fake = (name, body) => {
    writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  fake(
    "gh",
    `echo "gh $*" >> "${dir}/calls"
case "$*" in
  *"/labels?per_page"*) ${labelsFail ? "exit 1" : "echo risk:low"} ;;
  *"--slurp"*) ${filesFail ? "exit 1" : 'echo "[[]]"'} ;;
esac`
  );
  fake("node", nodeScript);
  writeFileSync(join(dir, "step.sh"), run);
  const result = spawnSync("bash", [join(dir, "step.sh")], {
    encoding: "utf8",
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      GH_REPO: "o/r",
      PR_NUMBER: "7",
      CHANGED_FILES: "1",
      RUNNER_TEMP: dir,
      GITHUB_STEP_SUMMARY: join(dir, "summary"),
    },
  });
  let calls = "";
  try {
    calls = readFileSync(join(dir, "calls"), "utf8");
  } catch {
    // No gh call was made.
  }
  return { calls, result };
}

test("the risk label job labels risk:high when the classifier crashes (#3408)", () => {
  const { calls, result } = runRiskStep("echo boom >&2\nexit 1");
  assert.equal(result.status, 0, result.stderr);
  assert.ok(calls.includes("labels[]=risk:high"), calls);
  assert.ok(calls.includes("DELETE"), "the stale risk:low label is removed");
  const garbage = runRiskStep("echo nonsense");
  assert.ok(garbage.calls.includes("labels[]=risk:high"), garbage.calls);
});

test("the risk label job still applies the tier the classifier prints", () => {
  const { calls, result } = runRiskStep("echo risk-tier: standard");
  assert.equal(result.status, 0, result.stderr);
  assert.ok(calls.includes("labels[]=risk:standard"), calls);
  assert.equal(calls.includes("risk:high"), false);
});

test("a failed file fetch labels risk:high without running the classifier (#3449)", () => {
  const { calls, result } = runRiskStep("echo risk-tier: low", {
    filesFail: true,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(calls.includes("labels[]=risk:high"), calls);
  assert.equal(calls.includes("risk:low"), false);
});

test("a failed label read marks risk:high and fails the step (#3449)", () => {
  const { calls, result } = runRiskStep("echo risk-tier: low", {
    labelsFail: true,
  });
  assert.notEqual(result.status, 0);
  assert.ok(calls.includes("labels[]=risk:high"), calls);
});
