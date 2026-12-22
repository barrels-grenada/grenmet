// One published release, one `production` approval (#1634). The droplet deploy
// and every Worker deploy are jobs of the one Production Pipeline run and start
// waiting on the environment together. A job that only starts waiting after
// another approved job would ask again, so no gated job may depend on another.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const WORKFLOWS = new URL("../../.github/workflows/", import.meta.url);
const PIPELINE = "pipeline-prod.yml";
const WORKER_FILE = /^deploy-[a-z-]+-workers\.yml$/u;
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

const names = readdirSync(WORKFLOWS).filter((name) => name.endsWith(".yml"));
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
      RELEASE_TRIGGER.test(read(name).split("\njobs:\n")[0]) &&
      expand(name).some((job) => reachesProduction(job.body))
  );
  assert.deepEqual(gated, [PIPELINE]);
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

test("a Worker workflow is called by releases, can be redeployed alone and keeps its lock", () => {
  const groups = new Set();
  for (const name of workers) {
    const source = read(name);
    const triggers = source.split("\njobs:\n")[0];
    assert.match(triggers, WORKFLOW_CALL, name);
    assert.match(triggers, WORKFLOW_DISPATCH, name);
    assert.doesNotMatch(triggers, RELEASE_TRIGGER, name);
    assert.match(triggers, WORKER_CONCURRENCY, name);
    groups.add(triggers.match(WORKER_CONCURRENCY)[1]);
    // Environment secrets are read only by the gated job.
    const before = jobsOf(name).get("validate-ref");
    assert.ok(before, name);
    assert.deepEqual([...before.matchAll(SECRET_REFERENCE)], [], name);
    assert.equal(reachesProduction(before), false, name);
  }
  assert.equal(groups.size, workers.length);
});
