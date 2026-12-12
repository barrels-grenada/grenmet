// Runs the "Copy images by digest" step of .github/workflows/mirror-base-images.yml
// against a fake Docker Hub and GHCR (testdata/mirror-base-images/fake-registry.sh),
// so its retry, skip and error behaviour is checked without a registry (#2509, #2019).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKFLOW = join(
  HERE,
  "..",
  "..",
  ".github",
  "workflows",
  "mirror-base-images.yml"
);
const FAKE = join(HERE, "testdata", "mirror-base-images", "fake-registry.sh");
const STEP_NAME = "      - name: Copy images by digest\n";
const RUN_START = "        run: |\n";
const STEP_INDENT = 10;
const HUB_USER = "hub-test-user-01";
const HUB_SECRET = "hub-test-token-01";
const HUB_BEARER = "fake-hub-bearer-01";

const OLD = `sha256:${"a".repeat(64)}`;
const NEW = `sha256:${"b".repeat(64)}`;
const PINNED = `sha256:${"c".repeat(64)}`;
const OTHER = `sha256:${"d".repeat(64)}`;

const PULL_LIMIT_ERROR =
  /::error title=Base image not mirrored::docker\.io\/library\/python@sha256:c+ -> ghcr\.io\/barrels-grenada\/base\/python:sha256-c+: Docker Hub answered 429 Too Many Requests.*Fix: re-run this workflow/u;
const LIMIT_SKIPPED =
  /::error title=Base image not mirrored::docker\.io\/library\/redis@sha256:d+ .*pull limit reached earlier in this run/u;
const TAG_WARNING =
  /::warning title=Mirror tag not refreshed::docker\.io\/library\/node:24-alpine -> .*429 Too Many Requests/u;
const REFUSED_SOURCE = /::error::Refusing source ghcr\.io\/evil\/node:24/u;
const REFUSED_TARGET = /::error::Refusing target ghcr\.io\/someone\/node:24/u;
const REFUSED_DIGEST = /::error::Refusing digest sha256:nothex/u;
const PULLS_LEFT =
  /Docker Hub pulls left \(count;w=window in seconds\): 87;w=21600/u;
const DIGEST_CHANGED =
  /ghcr\.io\/barrels-grenada\/base\/node:24-alpine is sha256:a+, expected sha256:b+/u;

const COPY_GAVE_UP = /copy failed after 3 attempts/u;
const SUMMARY_HEADING = /### Not mirrored/u;
const SUMMARY_FIX = /Re-run failed jobs/u;

const hasJq = spawnSync("jq", ["--version"]).status === 0;

function copyStep() {
  const source = readFileSync(WORKFLOW, "utf8");
  const step = source.split(STEP_NAME)[1];
  assert.ok(step, "the workflow has a 'Copy images by digest' step");
  const lines = step.split(RUN_START)[1].split("\n");
  const body = [];
  for (const line of lines) {
    if (line.trim() !== "" && !line.startsWith(" ".repeat(STEP_INDENT))) {
      break;
    }
    body.push(line.slice(STEP_INDENT));
  }
  return body.join("\n");
}

const key = (reference) => reference.replace(/[/:@]/gu, "_");

function pinned(name, digest) {
  return {
    kind: "pinned",
    source: `docker.io/library/${name}@${digest}`,
    target: `ghcr.io/barrels-grenada/base/${name}:sha256-${digest.slice(7)}`,
    digest,
  };
}

function track(name, tag) {
  return {
    kind: "track",
    source: `docker.io/library/${name}:${tag}`,
    target: `ghcr.io/barrels-grenada/base/${name}:${tag}`,
    digest: null,
  };
}

/**
 * Run the step. `refs` maps a reference to the digest its tag points at,
 * `limit` lists sources that answer 429, `flaky` maps a source to how many
 * times its copy fails first, `mutate` maps a source to the digest its copy
 * stores instead of its own.
 */
function run(
  operations,
  { refs = {}, limit = [], flaky = {}, mutate = {}, badhead = {} } = {}
) {
  const root = mkdtempSync(join(tmpdir(), "mirror-base-images-"));
  const state = join(root, "state");
  const bin = join(root, "bin");
  const temp = join(root, "runner-temp");
  for (const directory of ["ref", "limit", "flaky", "mutate", "badhead"]) {
    mkdirSync(join(state, directory), { recursive: true });
  }
  mkdirSync(bin);
  mkdirSync(temp);
  for (const name of ["docker", "curl"]) {
    copyFileSync(FAKE, join(bin, name));
    chmodSync(join(bin, name), 0o755);
  }
  for (const [reference, digest] of Object.entries(refs)) {
    writeFileSync(join(state, "ref", key(reference)), `${digest}\n`);
  }
  for (const source of limit) {
    writeFileSync(join(state, "limit", key(source)), "");
  }
  for (const [source, times] of Object.entries(flaky)) {
    writeFileSync(join(state, "flaky", key(source)), `${times}\n`);
  }
  for (const [reference, value] of Object.entries(badhead)) {
    writeFileSync(join(state, "badhead", key(reference)), `${value}\n`);
  }
  for (const [source, digest] of Object.entries(mutate)) {
    writeFileSync(join(state, "mutate", key(source)), `${digest}\n`);
  }
  const summary = join(root, "summary.md");
  const result = spawnSync("bash", ["-c", copyStep()], {
    encoding: "utf8",
    env: {
      PATH: [bin, process.env.PATH].join(delimiter),
      HOME: root,
      STATE: state,
      OWNER: "barrels-grenada",
      OPERATIONS: JSON.stringify(operations),
      RUNNER_TEMP: temp,
      GITHUB_STEP_SUMMARY: summary,
      DOCKERHUB_USERNAME: HUB_USER,
      DOCKERHUB_TOKEN: HUB_SECRET,
      COPY_ATTEMPTS: "3",
      COPY_BACKOFF_SECONDS: "0",
    },
  });
  const read = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "");
  const outcome = {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    calls: read(join(state, "calls")).split("\n").filter(Boolean),
    summary: read(summary),
    targets: read(join(temp, "targets.txt")).split("\n").filter(Boolean),
  };
  rmSync(root, { recursive: true, force: true });
  return outcome;
}

const hubGets = (calls) =>
  calls.filter(
    (call) =>
      call.startsWith("create ") || call.startsWith("inspect docker.io/")
  );

test("an unchanged mirror makes no Docker Hub pulls (#2019)", {
  skip: !hasJq && "jq is not installed",
}, () => {
  const node = track("node", "24-alpine");
  const python = pinned("python", PINNED);
  const result = run([node, python], {
    refs: {
      "docker.io/library/node:24-alpine": NEW,
      [node.target]: NEW,
      [python.target]: PINNED,
    },
  });
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(hubGets(result.calls), [], result.calls.join("\n"));
  assert.ok(
    result.calls.some((call) =>
      call.startsWith("head docker.io/library/node:24-alpine ")
    )
  );
  assert.deepEqual(result.targets.sort(), [node.target, python.target].sort());
  assert.match(result.output, PULLS_LEFT);
});

test("a moved tag is copied and verified against the digest Docker Hub reported", {
  skip: !hasJq && "jq is not installed",
}, () => {
  const node = track("node", "24-alpine");
  const result = run([node], {
    refs: { "docker.io/library/node:24-alpine": NEW, [node.target]: OLD },
  });
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(hubGets(result.calls), [
    "create docker.io/library/node:24-alpine",
  ]);
  assert.deepEqual(result.targets, [node.target]);
});

test("Docker Hub is authenticated with the secrets, passed on stdin and not as arguments", {
  skip: !hasJq && "jq is not installed",
}, () => {
  const node = track("node", "24-alpine");
  const result = run([node], {
    refs: { "docker.io/library/node:24-alpine": NEW, [node.target]: NEW },
  });
  const token = result.calls.find((call) => call.startsWith("token "));
  assert.ok(token, result.calls.join("\n"));
  const [args, stdin] = token.split(" stdin=");
  assert.ok(!args.includes(HUB_SECRET));
  assert.ok(stdin.includes(`${HUB_USER}:${HUB_SECRET}`));
  const head = result.calls.find((call) => call.startsWith("head "));
  assert.ok(head, result.calls.join("\n"));
  const [headArgs, headStdin] = head.split(" stdin=");
  assert.ok(!headArgs.includes(HUB_BEARER));
  assert.ok(headStdin.includes(`Authorization: Bearer ${HUB_BEARER}`));
});

test("pinned digests are copied before floating tags", {
  skip: !hasJq && "jq is not installed",
}, () => {
  const node = track("node", "24-alpine");
  const python = pinned("python", PINNED);
  const result = run([node, python], {
    refs: { "docker.io/library/node:24-alpine": NEW },
  });
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(hubGets(result.calls), [
    `create ${python.source}`,
    `create ${node.source}`,
  ]);
});

test("a transient copy failure is retried and then succeeds", {
  skip: !hasJq && "jq is not installed",
}, () => {
  const python = pinned("python", PINNED);
  const result = run([python], { flaky: { [python.source]: 2 } });
  assert.equal(result.status, 0, result.output);
  assert.equal(hubGets(result.calls).length, 3);
  assert.deepEqual(result.targets, [python.target]);
});

test("retries are bounded: a copy that keeps failing is reported once", {
  skip: !hasJq && "jq is not installed",
}, () => {
  const python = pinned("python", PINNED);
  const result = run([python], { flaky: { [python.source]: 10 } });
  assert.equal(result.status, 1);
  assert.equal(hubGets(result.calls).length, 3);
  assert.match(result.output, COPY_GAVE_UP);
  assert.deepEqual(result.targets, []);
});

test("a pull limit stops Docker Hub calls and names each missing image and the fix", {
  skip: !hasJq && "jq is not installed",
}, () => {
  const python = pinned("python", PINNED);
  const redis = pinned("redis", OTHER);
  const node = track("node", "24-alpine");
  const result = run([node, python, redis], {
    refs: { "docker.io/library/node:24-alpine": NEW },
    limit: [python.source],
  });
  assert.equal(result.status, 1);
  // One attempt for python, then nothing else from Docker Hub.
  assert.deepEqual(hubGets(result.calls), [`create ${python.source}`]);
  assert.ok(!result.calls.some((call) => call.startsWith("head ")));
  assert.match(result.output, PULL_LIMIT_ERROR);
  assert.match(result.output, LIMIT_SKIPPED);
  assert.match(result.summary, SUMMARY_HEADING);
  assert.match(result.summary, SUMMARY_FIX);
});

test("a floating tag that cannot be refreshed is a warning, not a failure", {
  skip: !hasJq && "jq is not installed",
}, () => {
  const node = track("node", "24-alpine");
  const result = run([node], {
    refs: { "docker.io/library/node:24-alpine": NEW, [node.target]: OLD },
    limit: [node.source],
  });
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, TAG_WARNING);
  assert.deepEqual(result.targets, []);
});

test("a copy whose digest differs from the source is always an error", {
  skip: !hasJq && "jq is not installed",
}, () => {
  const node = track("node", "24-alpine");
  const result = run([node], {
    refs: { "docker.io/library/node:24-alpine": NEW },
    mutate: { [node.source]: OLD },
  });
  assert.equal(result.status, 1);
  assert.match(result.output, DIGEST_CHANGED);
  assert.deepEqual(result.targets, []);
});

test("a malformed Docker-Content-Digest is ignored and read with a GET", {
  skip: !hasJq && "jq is not installed",
}, () => {
  const node = track("node", "24-alpine");
  const result = run([node], {
    refs: { "docker.io/library/node:24-alpine": NEW, [node.target]: NEW },
    badhead: { "docker.io/library/node:24-alpine": "sha256:../../evil" },
  });
  assert.equal(result.status, 0, result.output);
  assert.ok(result.calls.includes(`inspect ${node.source}`));
  assert.deepEqual(result.targets, [node.target]);
});

test("a malformed plan digest is refused", {
  skip: !hasJq && "jq is not installed",
}, () => {
  const python = { ...pinned("python", PINNED), digest: "sha256:nothex" };
  const result = run([python]);
  assert.equal(result.status, 1);
  assert.match(result.output, REFUSED_DIGEST);
  assert.deepEqual(hubGets(result.calls), []);
});

test("the source and target allowlists still refuse anything outside them", {
  skip: !hasJq && "jq is not installed",
}, () => {
  const source = run([
    { ...track("node", "24"), source: "ghcr.io/evil/node:24" },
  ]);
  assert.equal(source.status, 1);
  assert.match(source.output, REFUSED_SOURCE);
  assert.deepEqual(hubGets(source.calls), []);
  const target = run([
    { ...track("node", "24"), target: "ghcr.io/someone/node:24" },
  ]);
  assert.equal(target.status, 1);
  assert.match(target.output, REFUSED_TARGET);
});
