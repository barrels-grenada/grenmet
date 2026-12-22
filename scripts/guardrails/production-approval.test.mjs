// One published release, one `production` approval (#1634). The droplet deploy
// and every Worker deploy are jobs of the one Production Pipeline run and start
// waiting on the environment together. A job that only starts waiting after
// another approved job would ask again, so no gated job may depend on another.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const WORKFLOWS = new URL("../../.github/workflows/", import.meta.url);
const PIPELINE = "pipeline-prod.yml";
const WORKER_FILE = /^deploy-[a-z-]+-workers\.yml$/u;
const WORKFLOW_FILE = /\.ya?ml$/u;
const RELEASE_LIST = /^on:[ \t]*\n(?:[ \t]*- .*\n)*?[ \t]*- ['"]?release\b/mu;
const PUSH_SHORTHAND =
  /^on:[ \t]*(?:push\b|\[[^\]]*\bpush\b)|^on:[ \t]*\n(?:[ \t]*- .*\n)*?[ \t]*- ['"]?push\b/mu;
const PUSH_BLOCK = /^ {2}push:.*\n((?: {3,}.*\n|[ \t]*\n)*)/mu;
const BRANCH_FILTER = /^ {4}branches:/mu;
const TAG_FILTER = /^ {4}tags(?:-ignore)?:/mu;
const REFERENCE_SCRIPT =
  /^ +run: bash scripts\/production\/validate-ref\.sh$/mu;
const REFERENCE_CONDITION =
  /^ {4}if: >-\n {6}\$\{\{ github\.event_name != 'pull_request' && github\.event_name != 'pull_request_target'\n {6}&& \(github\.ref == 'refs\/heads\/staging' \|\| startsWith\(github\.ref, 'refs\/tags\/v'\)\) \}\}$/mu;
const CHECKOUT_REF = /^[ \t]+(?:- )?(?:with: *\{.*\b)?ref:/mu;
const CLOUDFLARE_TOKEN = /secrets\.CLOUDFLARE_API_TOKEN\b/u;
const PAGES_PREVIEW = "pages-preview-deploy.yml";
const SERVER_ROLLED_BACK =
  /Rolled back the server \(API and Docker web apps\)/u;
const WHOLE_RELEASE_GONE = /v2\.0\.1 is not live/u;
const IF_SERVER_BACK = "If the server is back on an earlier release";
const CONTINUE_ON_ERROR = /continue-on-error/u;
const PERMISSIONS_KEY = /^[ \t]*permissions:/gmu;
const READ_ONLY_PERMISSIONS = /^permissions:\n {2}contents: read\n(?! )/mu;
const JOB_HEADER = /^ {2}([A-Za-z0-9_-]+):[ \t]*\n/gmu;
const RELEASE_TRIGGER =
  /^ {2}release:|^on:[ \t]*(?:release\b|\[[^\]]*\brelease\b)/mu;
const JOB_ENVIRONMENT = /^ {4}environment:[ \t]*(.*)\n((?: {6,}.*\n)*)/mu;
const NON_PRODUCTION =
  /^(?:staging|build|cloudflare-preview|[a-z]+-(?:backup|contract|promotion))$/u;
const LOCAL_CALL = /^ {4}uses: \.\/\.github\/workflows\/(\S+)$/mu;
const INLINE_NEEDS = /^ {4}needs: (?:\[([^\]]*)\]|([A-Za-z0-9_-]+))[ \t]*$/mu;
const WORKER_DEPLOY =
  /opennextjs-cloudflare deploy|wrangler(?:"| )(?:versions )?deploy\b/u;
const TAG_GATE =
  /^ {4}environment:\n {6}name: \$\{\{ startsWith\(github\.ref, 'refs\/tags\/v'\) && 'production' \|\| 'staging' \}\}$/mu;
const CALL_PERMISSIONS = /^ {4}permissions:\n {6}contents: read\n(?! {6})/mu;
const JOB_IF = /^ {4}if:/mu;
const STRATEGY = /^ {4}strategy:/mu;
const SECRET_REFERENCE = /secrets\.([A-Z0-9_]+)/gu;
const WORKFLOW_CALL = /^ {2}workflow_call:/mu;
const WORKFLOW_DISPATCH = /^ {2}workflow_dispatch:/mu;
const WORKER_CONCURRENCY =
  /^concurrency:\n {2}group: ([a-z-]+)-workers-\$\{\{ [^\n]+ \}\}\n {2}cancel-in-progress: false$/mu;

const names = readdirSync(WORKFLOWS).filter((name) => WORKFLOW_FILE.test(name));
const read = (name) => readFileSync(new URL(name, WORKFLOWS), "utf8");
const workers = names.filter((name) => WORKER_FILE.test(name)).sort();

function jobsOf(name) {
  const body = `${read(name).split("\njobs:\n")[1] ?? ""}\n`;
  const headers = [...body.matchAll(JOB_HEADER)];
  return new Map(
    headers.map((header, index) => [
      header[1],
      body.slice(header.index + header[0].length, headers[index + 1]?.index),
    ])
  );
}

const needsOf = (body) => {
  const match = body.match(INLINE_NEEDS);
  if (!match) {
    assert.ok(!body.includes("\n    needs:"), "write needs: on one line");
    return [];
  }
  return (match[1] ?? match[2]).split(",").map((need) => need.trim());
};

/** True when the job's environment is, or could evaluate to, `production`. */
function reachesProduction(body) {
  const match = body.match(JOB_ENVIRONMENT);
  if (!match) return false;
  const value = match[1].trim() || match[2].split("name:")[1]?.split("\n")[0];
  return !NON_PRODUCTION.test(value.trim());
}

const triggersOf = (name) => read(name).split("\njobs:\n")[0];

const releaseTriggered = (triggers) =>
  RELEASE_TRIGGER.test(triggers) || RELEASE_LIST.test(triggers);

/** True when pushing a tag starts the workflow: a push without a branch filter. */
function startsOnTagPush(triggers) {
  if (PUSH_SHORTHAND.test(triggers)) return true;
  const push = `${triggers}\n`.match(PUSH_BLOCK)?.[1];
  return (
    push !== undefined && (TAG_FILTER.test(push) || !BRANCH_FILTER.test(push))
  );
}

/** Every job a workflow runs, with local reusable workflows expanded. */
function expand(name, prefix = "", inherited = []) {
  const jobs = jobsOf(name);
  return [...jobs].flatMap(([id, body]) => {
    const needs = [
      ...inherited,
      ...needsOf(body).map((need) => `${prefix}${need}`),
    ];
    const called = body.match(LOCAL_CALL)?.[1];
    return called
      ? expand(called, `${prefix}${id}/`, needs)
      : [{ id: `${prefix}${id}`, needs, body, workflow: name }];
  });
}

/** Ancestors of a job; a need naming a calling job covers every job inside it. */
function ancestors(job, all, seen = new Set()) {
  for (const need of job.needs)
    for (const other of all)
      if (
        (other.id === need || other.id.startsWith(`${need}/`)) &&
        !seen.has(other)
      ) {
        seen.add(other);
        ancestors(other, all, seen);
      }
  return seen;
}

test("only the Production Pipeline reaches production on a published release", () => {
  const gated = names.filter(
    (name) =>
      releaseTriggered(triggersOf(name)) &&
      expand(name).some((job) => reachesProduction(job.body))
  );
  assert.deepEqual(gated, [PIPELINE]);
});

test("no tag push starts a job that can reach production", () => {
  assert.deepEqual(
    names.filter(
      (name) =>
        startsOnTagPush(triggersOf(name)) &&
        expand(name).some((job) => reachesProduction(job.body))
    ),
    []
  );
});

test("the droplet and every Worker wait on production together: one approval", () => {
  const all = expand(PIPELINE);
  const gated = all.filter((job) => reachesProduction(job.body));
  assert.ok(workers.length >= 9);
  assert.equal(gated.length, workers.length + 1);
  assert.deepEqual(
    gated.map((job) => job.workflow).sort(),
    [...workers, "deploy.yml"].sort()
  );
  for (const job of gated) {
    const before = [...ancestors(job, all)];
    assert.deepEqual(
      before.filter((other) => reachesProduction(other.body)).map((o) => o.id),
      [],
      `${job.id} starts waiting only after an approved job, so it asks again`
    );
    // The same preparation for every deploy: release scope, staging-verified
    // images, then the reference check of its own workflow.
    assert.deepEqual(
      before.map((other) => other.id.split("/").at(-1)).sort(),
      ["promote", "release-scope", "validate-ref"],
      job.id
    );
  }
});

test("each Worker is its own call, with read-only permissions and no way round the gate", () => {
  const calls = [...jobsOf(PIPELINE).values()].filter((body) =>
    WORKER_FILE.test(body.match(LOCAL_CALL)?.[1] ?? "")
  );
  assert.deepEqual(
    calls.map((body) => body.match(LOCAL_CALL)[1]).sort(),
    workers
  );
  const others = [...jobsOf(PIPELINE).keys()];
  for (const body of calls) {
    const file = body.match(LOCAL_CALL)[1];
    assert.deepEqual(needsOf(body), ["release-scope", "promote"], file);
    assert.match(body, CALL_PERMISSIONS, file);
    assert.ok(body.includes("\n    secrets: inherit\n"), file);
    // No condition and no matrix: a failure never skips or cancels a sibling.
    assert.doesNotMatch(body, JOB_IF, file);
    assert.doesNotMatch(body, STRATEGY, file);
  }
  // Nothing waits on a Worker, so a failed one never stops the droplet deploy,
  // its rollback or the image tags.
  const callers = others.filter((id) =>
    calls.includes(jobsOf(PIPELINE).get(id))
  );
  for (const [id, body] of jobsOf(PIPELINE))
    for (const need of needsOf(body))
      assert.ok(!callers.includes(need), `${id} waits on ${need}`);
});

test("no Worker can be deployed without the environment gate", () => {
  let deploys = 0;
  for (const name of names)
    for (const [id, body] of jobsOf(name)) {
      if (!WORKER_DEPLOY.test(body)) continue;
      deploys += 1;
      assert.ok(WORKER_FILE.test(name), `${name}: not a Worker workflow`);
      assert.match(body, TAG_GATE, `${name} ${id}`);
      assert.deepEqual(needsOf(body), ["validate-ref"], name);
    }
  assert.equal(deploys, workers.length);
});

test("only a gated Worker job or the Pages preview reads the Cloudflare deploy token", () => {
  for (const name of names)
    for (const [id, body] of jobsOf(name)) {
      if (!CLOUDFLARE_TOKEN.test(body) || name === PAGES_PREVIEW) continue;
      assert.ok(WORKER_FILE.test(name), `${name} ${id}`);
      assert.match(body, TAG_GATE, `${name} ${id}`);
      assert.match(body, WORKER_DEPLOY, `${name} ${id}`);
    }
});

test("a Worker workflow is called by releases, can be redeployed alone and keeps its lock", () => {
  const groups = new Set();
  for (const name of workers) {
    const source = read(name);
    const triggers = source.split("\njobs:\n")[0];
    assert.match(triggers, WORKFLOW_CALL, name);
    assert.match(triggers, WORKFLOW_DISPATCH, name);
    assert.equal(releaseTriggered(triggers), false, name);
    assert.match(triggers, WORKER_CONCURRENCY, name);
    groups.add(triggers.match(WORKER_CONCURRENCY)[1]);
    // Environment secrets are read only by the gated job.
    const before = jobsOf(name).get("validate-ref");
    assert.ok(before, name);
    // The reference check is what ties a deploy to a released commit, and each
    // checkout takes the commit of the run.
    assert.match(before, REFERENCE_SCRIPT, name);
    assert.match(before, REFERENCE_CONDITION, name);
    assert.doesNotMatch(source, CHECKOUT_REF, name);
    // A failed check or step stops the deploy and shows as failed, with no more
    // than read access.
    assert.doesNotMatch(jobsOf(name).get("deploy"), JOB_IF, name);
    assert.doesNotMatch(source, CONTINUE_ON_ERROR, name);
    assert.equal(source.match(PERMISSIONS_KEY)?.length, 1, name);
    assert.match(source, READ_ONLY_PERMISSIONS, name);
    assert.deepEqual([...before.matchAll(SECRET_REFERENCE)], [], name);
    assert.equal(reachesProduction(before), false, name);
  }
  assert.equal(groups.size, workers.length);
});

/** The script of the rollback job's last step, as the runner would run it. */
function reportScript() {
  const step = jobsOf(PIPELINE)
    .get("rollback")
    .split("- name: Report the outcome\n")[1];
  return step
    .split("        run: |\n")[1]
    .split("\n")
    .map((line) => line.slice(10))
    .join("\n");
}

/** Runs the report with a `gh` that only records what it was asked to post. */
function report(outcome) {
  const dir = mkdtempSync(join(tmpdir(), "rollback-report-"));
  const posted = join(dir, "posted");
  writeFileSync(
    join(dir, "gh"),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> '${posted}'\n`
  );
  chmodSync(join(dir, "gh"), 0o755);
  writeFileSync(posted, "");
  spawnSync("bash", ["-c", reportScript()], {
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      GITHUB_SERVER_URL: "https://github.example",
      GITHUB_REPOSITORY: "owner/repo",
      GITHUB_STEP_SUMMARY: join(dir, "summary"),
      FAILED_TAG: "v2.0.1",
      RUN_URL: "https://github.example/owner/repo/actions/runs/1",
      INCIDENT: "7",
      // The runner defines every name in `env:`, empty when a step was skipped.
      TITLE: "",
      DECISION: "",
      REASON: "",
      PREVIOUS_TAG: "",
      ROLLBACK_RUN: "",
      ROLLBACK_RUN_STATE: "",
      ...outcome,
    },
  });
  const text = readFileSync(posted, "utf8");
  rmSync(dir, { recursive: true, force: true });
  return text;
}

test("the rollback report says the Workers were not rolled back and how to put them back (#1634)", () => {
  const rolledBack = report({
    JOB_STATUS: "success",
    DECISION: "rollback",
    PREVIOUS_TAG: "v2.0.0",
  });
  assert.match(rolledBack, SERVER_ROLLED_BACK);
  // The whole release is never described as gone while its Workers may run.
  assert.doesNotMatch(rolledBack, WHOLE_RELEASE_GONE);
  assert.ok(
    rolledBack.includes(
      "gh workflow run deploy-<app>-workers.yml --ref v2.0.0"
    ),
    rolledBack
  );
  assert.ok(!rolledBack.includes(IF_SERVER_BACK), rolledBack);
  // Anywhere else the server may still be on the failed release, so putting the
  // Workers back is never advised without saying when.
  for (const outcome of [
    {
      JOB_STATUS: "success",
      DECISION: "stop",
      REASON: "contract migration",
      PREVIOUS_TAG: "v2.0.0",
    },
    { JOB_STATUS: "success", DECISION: "stop", REASON: "no earlier release" },
    { JOB_STATUS: "failure", DECISION: "rollback", PREVIOUS_TAG: "v2.0.0" },
    { JOB_STATUS: "failure" },
  ]) {
    const text = report(outcome);
    assert.ok(text.includes("Workers are not rolled back"), text);
    assert.ok(text.includes("`Worker <app>`"), text);
    assert.ok(text.includes("deploy-<app>-workers.yml --ref"), text);
    assert.ok(text.includes("actions/runs/1"), text);
    assert.ok(text.includes(IF_SERVER_BACK), text);
    assert.ok(
      text.includes(
        "If it stays on v2.0.1, leave the Workers there until you decide."
      ),
      text
    );
  }
});
