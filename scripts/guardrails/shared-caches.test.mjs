// The pnpm store and the Playwright browser each have one shared copy, saved only
// by a push to dev (docs/operations/release-runbook.md, "Shared dependency
// caches"), and the browser install is bounded and retried.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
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

const root = fileURLToPath(new URL("../../", import.meta.url));
const script = join(root, "scripts/ci/install-chromium.sh");

const sources = [
  ...readdirSync(join(root, ".github/workflows")).map(
    (name) => `.github/workflows/${name}`
  ),
  ...readdirSync(join(root, ".github/actions")).map(
    (name) => `.github/actions/${name}/action.yml`
  ),
];
const STEP_START = /^\s*- /mu;
const BUILT_IN_PNPM_CACHE = /^\s*cache:\s*["']?pnpm/mu;
const SAVES = /uses:\s*actions\/cache(?:\/save)?@/u;
const SHARED = /ms-playwright|pnpm-store/u;
const DEV_PUSH_ONLY =
  /^\s*if: .*github\.event_name == 'push' && github\.ref == 'refs\/heads\/dev'/u;
const EITHER = /\|\|/u;
const BARE_INSTALL = /playwright install/u;

/** Steps that would write one of the shared caches from somewhere else. */
function badWriters(source) {
  if (BUILT_IN_PNPM_CACHE.test(source)) {
    return ["setup-node's cache: pnpm saves on every miss"];
  }
  return source.split(STEP_START).filter((step) => {
    if (!(SAVES.test(step) && SHARED.test(step))) {
      return false;
    }
    const condition = step.split("\n").find((line) => DEV_PUSH_ONLY.test(line));
    return !condition || EITHER.test(condition);
  });
}

test("only a push to dev saves the shared pnpm store and browser", () => {
  for (const name of sources) {
    assert.deepEqual(
      badWriters(readFileSync(join(root, name), "utf8")),
      [],
      name
    );
  }
});

test("the writer check catches the forms it replaced", () => {
  const combined = [
    "      - uses: actions/cache@abc",
    "        with:",
    "          path: ~/.cache/ms-playwright",
  ].join("\n");
  assert.equal(badWriters(combined).length, 1);
  assert.equal(badWriters("        cache: pnpm").length, 1);
});

test("browser journeys install Chromium only through the bounded script", () => {
  const workflow = readFileSync(
    join(root, ".github/workflows/e2e.yml"),
    "utf8"
  );
  assert.ok(workflow.includes("run: bash scripts/ci/install-chromium.sh"));
  assert.ok(!BARE_INSTALL.test(workflow));
});

/** Runs the script against a fake Playwright whose body is `body`. */
function install(t, body) {
  const dir = mkdtempSync(join(tmpdir(), "install-chromium-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const executable = (name, text) => {
    const path = join(bin, name);
    writeFileSync(path, `#!/bin/sh\n${text}\n`);
    chmodSync(path, 0o755);
    return path;
  };
  executable("sudo", 'exec "$@"');
  executable("dpkg", 'echo "repair" >> "$TEST_LOG"');
  const log = join(dir, "log");
  writeFileSync(log, "");
  const result = spawnSync("bash", [script], {
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      PLAYWRIGHT_BIN: executable(
        "playwright",
        `echo "$*" >> "$TEST_LOG"\n${body}`
      ),
      PLAYWRIGHT_BROWSERS_PATH: join(dir, "browsers"),
      CHROMIUM_ATTEMPT_SECONDS: "1",
      TEST_LOG: log,
    },
  });
  return { result, calls: readFileSync(log, "utf8").trim().split("\n") };
}

test("an install that hangs is stopped, retried once, then reported", (t) => {
  const { result, calls } = install(t, "sleep 30");
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(calls, ["install chromium", "install chromium"]);
  assert.ok(result.stdout.includes("::error::Chromium download: gave up"));
});

test("an install that fails once and then works succeeds", (t) => {
  const { result, calls } = install(
    t,
    'if [ ! -f "$TEST_LOG.failed" ]; then touch "$TEST_LOG.failed"; exit 1; fi'
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(calls, [
    "install chromium",
    "install chromium",
    "install-deps chromium",
  ]);
});

test("system libraries have the same bound, with a dpkg repair before the retry", (t) => {
  const { result, calls } = install(
    t,
    'if [ "$1" = install-deps ]; then sleep 30; fi'
  );
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(calls, [
    "install chromium",
    "install-deps chromium",
    "repair",
    "install-deps chromium",
  ]);
});
