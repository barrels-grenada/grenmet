import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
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

const script = fileURLToPath(new URL("copy-iwxxm-schemas.sh", import.meta.url));

/**
 * Runs the script against a local Git repository that has the tag `v1`. `fake`
 * replaces commands: name to shell body.
 */
function copy(t, { files, tag = "v1", fake = {} }) {
  const dir = mkdtempSync(join(tmpdir(), "copy-iwxxm-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repository = join(dir, "repository");
  mkdirSync(join(repository, "outer/deep"), { recursive: true });
  writeFileSync(join(repository, "a.xsd"), "alpha");
  writeFileSync(join(repository, "outer/deep/b.xsd"), "beta");
  writeFileSync(join(repository, "extra.xsd"), "not in the manifest");
  // As upstream does: the release archive leaves this folder out, a clone does not.
  writeFileSync(join(repository, ".gitattributes"), "outer export-ignore\n");
  const git = (...args) =>
    execFileSync("git", [
      "-C",
      repository,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ]);
  git("init", "--quiet");
  git("add", ".");
  git("commit", "--quiet", "--message", "schemas");
  git("tag", "v1");

  const manifest = join(dir, "manifest.json");
  writeFileSync(
    manifest,
    JSON.stringify({
      source: `file://${repository}`,
      tag,
      files: Object.fromEntries(files.map((name) => [name, "sha"])),
    })
  );
  const destination = join(dir, "schemas/2025-2");
  mkdirSync(destination, { recursive: true });
  writeFileSync(join(destination, "old.xsd"), "old");
  const bin = join(dir, "bin");
  const log = join(dir, "log");
  mkdirSync(bin);
  writeFileSync(log, "");
  for (const [name, body] of Object.entries(fake)) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const result = spawnSync("bash", [script], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      TEST_LOG: log,
      IWXXM_MANIFEST: manifest,
      IWXXM_DESTINATION: destination,
      IWXXM_RETRY_SECONDS: "0",
    },
  });
  return { result, destination, log: readFileSync(log, "utf8") };
}

test("copies exactly the files that the manifest names", (t) => {
  const { result, destination } = copy(t, {
    files: ["a.xsd", "outer/deep/b.xsd"],
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(destination, "a.xsd"), "utf8"), "alpha");
  assert.equal(
    readFileSync(join(destination, "outer/deep/b.xsd"), "utf8"),
    "beta"
  );
  assert.ok(!existsSync(join(destination, "extra.xsd")));
  assert.ok(!existsSync(join(destination, "old.xsd")));
  assert.deepEqual(readdirSync(join(destination, "..")), ["2025-2"]);
});

test("a failed copy warns, passes and leaves the old files alone", (t) => {
  for (const options of [
    { files: ["a.xsd"], tag: "missing" },
    { files: ["a.xsd", "missing.xsd"] },
  ]) {
    const { result, destination } = copy(t, options);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes("::warning::"), result.stdout);
    assert.ok(existsSync(join(destination, "old.xsd")));
    assert.ok(!existsSync(join(destination, "a.xsd")));
  }
});

test("without a temporary directory it deletes nothing", (t) => {
  for (const mktemp of ["exit 1", "exit 0"]) {
    const { result, destination, log } = copy(t, {
      files: ["a.xsd"],
      fake: { mktemp, rm: 'echo "$*" >> "$TEST_LOG"' },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes("::warning::"), result.stdout);
    assert.equal(log, "");
    assert.ok(existsSync(join(destination, "old.xsd")));
  }
});

test("a failed swap puts the old files back", (t) => {
  const { result, destination } = copy(t, {
    files: ["a.xsd"],
    fake: {
      mv: 'case "$2" in */files) exit 1 ;; esac\nPATH=/usr/bin:/bin exec mv "$@"',
    },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes("::warning::"), result.stdout);
  assert.deepEqual(readdirSync(destination), ["old.xsd"]);
  assert.deepEqual(readdirSync(join(destination, "..")), ["2025-2"]);
});

const STEP_START = /^\s*- /mu;
const CACHE_PATH = /^\s*path: (.*iwxxm_xsd.*)$/mu;
const CACHE_KEY = /^\s*key: (.*hashFiles.*)$/mu;
const SAVES = /actions\/cache(?:\/save)?@/u;
const TRUSTED_SAVE =
  "if: steps.iwxxm-cache.outputs.cache-hit != 'true' && github.event_name == 'push' && (github.ref == 'refs/heads/dev' || github.ref == 'refs/heads/main')\n";

/** The steps of a workflow that touch the schemas. */
function schemaSteps(name) {
  const path = new URL(`../../.github/workflows/${name}`, import.meta.url);
  return readFileSync(path, "utf8")
    .split(STEP_START)
    .filter((step) => step.includes("iwxxm"));
}

test("the API tests read the copy that only a push to dev or main saves", () => {
  const reader = schemaSteps("ci-api.yml");
  const writer = schemaSteps("ci-shared-caches.yml");
  for (const steps of [reader, writer]) {
    const order = [
      "cache/restore@",
      "copy-iwxxm-schemas.sh",
      "fetch_iwxxm",
    ].map((text) => steps.findIndex((step) => step.includes(text)));
    assert.ok(order[0] >= 0 && order[0] < order[1] && order[1] < order[2]);
  }
  const [restored, looked] = [reader, writer].map((steps) =>
    steps.find((step) => step.includes("cache/restore@"))
  );
  assert.equal(CACHE_PATH.exec(restored)[1], CACHE_PATH.exec(looked)[1]);
  assert.equal(CACHE_KEY.exec(restored)[1], CACHE_KEY.exec(looked)[1]);

  assert.deepEqual(
    reader.filter((step) => SAVES.test(step)),
    []
  );
  const saves = writer.filter(
    (step) => SAVES.test(step) && CACHE_PATH.test(step)
  );
  assert.equal(saves.length, 1);
  assert.ok(saves[0].includes(TRUSTED_SAVE));
  assert.equal(CACHE_PATH.exec(saves[0])[1], CACHE_PATH.exec(restored)[1]);
});
