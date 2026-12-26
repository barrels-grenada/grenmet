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
  symlinkSync,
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
function copy(t, { files, tag = "v1", commit, installed = false, fake = {} }) {
  const dir = mkdtempSync(join(tmpdir(), "copy-iwxxm-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repository = join(dir, "repository");
  mkdirSync(join(repository, "outer/deep"), { recursive: true });
  writeFileSync(join(repository, "a.xsd"), "alpha");
  writeFileSync(join(repository, "outer/deep/b.xsd"), "beta");
  writeFileSync(join(repository, "extra.xsd"), "not in the manifest");
  writeFileSync(join(dir, "outside"), "outside");
  symlinkSync(join(dir, "outside"), join(repository, "link.xsd"));
  // As upstream does: the release archive leaves this folder out, a clone does not.
  writeFileSync(join(repository, ".gitattributes"), "outer export-ignore\n");
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-C",
        repository,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { encoding: "utf8" }
    ).trim();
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
      tag_commit: commit ?? git("rev-parse", "HEAD"),
      files: Object.fromEntries(files.map((name) => [name, "sha"])),
    })
  );
  const parent = join(dir, "schemas");
  const destination = join(parent, "2025-2");
  if (installed) {
    mkdirSync(destination, { recursive: true });
    writeFileSync(join(destination, "old.xsd"), "old");
  }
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
  assert.equal(result.status, 0, result.stderr);
  return {
    destination,
    left: existsSync(parent) ? readdirSync(parent) : [],
    log: readFileSync(log, "utf8"),
    warned: result.stdout.includes("::warning::"),
  };
}

test("copies exactly the files that the manifest names", (t) => {
  const { destination, left, warned } = copy(t, {
    files: ["a.xsd", "outer/deep/b.xsd"],
  });
  assert.ok(!warned);
  assert.deepEqual(readdirSync(destination).sort(), ["a.xsd", "outer"]);
  assert.equal(readFileSync(join(destination, "a.xsd"), "utf8"), "alpha");
  assert.equal(
    readFileSync(join(destination, "outer/deep/b.xsd"), "utf8"),
    "beta"
  );
  assert.deepEqual(left, ["2025-2"]);
});

test("a second attempt follows a failed one", (t) => {
  const { log, left, warned } = copy(t, {
    files: ["a.xsd"],
    fake: {
      timeout:
        'echo try >> "$TEST_LOG"\n[ "$(wc -l < "$TEST_LOG")" -gt 1 ] || exit 1\nshift\nexec "$@"',
    },
  });
  assert.ok(!warned);
  assert.equal(log, "try\ntry\n");
  assert.deepEqual(left, ["2025-2"]);
});

test("a copy that cannot be made warns, passes and leaves nothing", (t) => {
  for (const [reason, options] of Object.entries({
    "missing tag": { files: ["a.xsd"], tag: "missing" },
    "missing file": { files: ["a.xsd", "missing.xsd"] },
    "moved tag": { files: ["a.xsd"], commit: "0".repeat(40) },
    "failed rename": { files: ["a.xsd"], fake: { mv: "exit 1" } },
    "no files": { files: [] },
  })) {
    const { left, warned } = copy(t, options);
    assert.ok(warned, reason);
    assert.deepEqual(left, [], reason);
  }
});

test("a name that leaves the folder stops the copy before the clone", (t) => {
  for (const name of [
    "../outside",
    "outer/../../outside",
    "/etc/hostname",
    "a.xsd\n../outside",
    "./a.xsd",
  ]) {
    const { left, log, warned } = copy(t, {
      files: ["a.xsd", name],
      fake: { timeout: 'echo clone >> "$TEST_LOG"; exit 1' },
    });
    assert.ok(warned, name);
    assert.equal(log, "", name);
    assert.deepEqual(left, [], name);
  }
});

test("a symbolic link in the clone is not followed", (t) => {
  const { destination } = copy(t, { files: ["link.xsd"] });
  assert.notEqual(
    readFileSync(join(destination, "link.xsd"), "utf8"),
    "outside"
  );
});

test("files that are already there stay as they are", (t) => {
  const { destination, left, warned } = copy(t, {
    files: ["a.xsd"],
    installed: true,
  });
  assert.ok(!warned);
  assert.deepEqual(readdirSync(destination), ["old.xsd"]);
  assert.deepEqual(left, ["2025-2"]);
});

test("without a temporary directory it deletes nothing", (t) => {
  for (const mktemp of ["exit 1", "exit 0"]) {
    const { log, warned } = copy(t, {
      files: ["a.xsd"],
      fake: { mktemp, rm: 'echo "$*" >> "$TEST_LOG"' },
    });
    assert.ok(warned);
    assert.equal(log, "");
  }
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

const HAS_CONDITION = /^\s*if:/mu;
const MISS = "if: steps.iwxxm-cache.outputs.cache-hit != 'true'\n";
const SAVED_KEY =
  /^\s*key: \$\{\{ steps\.iwxxm-cache\.outputs\.cache-primary-key \}\}$/mu;

test("the API tests read the copy that only a push to dev or main saves", () => {
  const reader = schemaSteps("ci-api.yml");
  const writer = schemaSteps("ci-shared-caches.yml").filter(
    (step) => !step.includes("ms-playwright")
  );
  const find = (steps, text) => steps.findIndex((step) => step.includes(text));
  for (const steps of [reader, writer]) {
    const restore = find(steps, "cache/restore@");
    const clone = find(steps, "copy-iwxxm-schemas.sh");
    const verify = find(steps, "run: uv run --frozen --package fast-back");
    assert.ok(restore >= 0 && restore < clone && clone < verify);
    assert.ok(steps[clone].includes(MISS));
  }
  const restored = reader[find(reader, "cache/restore@")];
  const looked = writer[find(writer, "cache/restore@")];
  assert.equal(CACHE_PATH.exec(restored)[1], CACHE_PATH.exec(looked)[1]);
  assert.equal(CACHE_KEY.exec(restored)[1], CACHE_KEY.exec(looked)[1]);

  // The API tests check every file, also after a restore, and never save.
  assert.ok(!HAS_CONDITION.test(reader[find(reader, "run: uv run")]));
  assert.equal(reader.filter((step) => SAVES.test(step)).length, 0);

  // The writer saves once, last, so only checked files.
  const saves = writer.filter((step) => SAVES.test(step));
  assert.equal(saves.length, 1);
  assert.equal(writer.at(-1), saves[0]);
  assert.ok(saves[0].includes(TRUSTED_SAVE));
  assert.ok(SAVED_KEY.test(saves[0]));
  assert.equal(CACHE_PATH.exec(saves[0])[1], CACHE_PATH.exec(restored)[1]);
});
