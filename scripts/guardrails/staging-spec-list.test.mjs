// Loads every staging spec through Playwright for both targets, so a spec that
// does not even compile (a bad import, a syntax error, a removed helper) fails
// here, on the pull request, instead of after a staging deploy (#4367).
// `--list` runs no test and needs no browser, stack or secret.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CONFIG = "tests/staging/playwright.config.ts";
const ADMIN_SIGNIN = /admin-signin\.spec\.ts/u;
const CAP_ALERTS = /cap-public-alerts\.spec\.ts/u;
const PRINTIX = /printix-rehearsal\.spec\.ts/u;
const TESTS = /^Total: (\d+) tests? in (\d+) files?$/mu;

function list(target) {
  const env = { ...process.env };
  // The default run must not depend on the shell's own settings.
  env.STAGING_TARGET = undefined;
  env.CI = undefined;
  if (target) env.STAGING_TARGET = target;
  const result = spawnSync(
    "pnpm",
    ["exec", "playwright", "test", "-c", CONFIG, "--list"],
    { cwd: ROOT, env, encoding: "utf8", timeout: 180_000 }
  );
  assert.equal(
    result.status,
    0,
    `playwright --list failed for target "${target ?? "staging"}":\n${result.stdout}\n${result.stderr}`
  );
  const total = TESTS.exec(result.stdout);
  assert.ok(total, `no test total in the list output:\n${result.stdout}`);
  return { text: result.stdout, tests: Number(total[1]) };
}

test("every spec loads for the staging target", () => {
  const staging = list(undefined);
  assert.ok(staging.tests > 0);
  assert.match(staging.text, ADMIN_SIGNIN);
});

test("every spec loads for the local target, minus @staging-only", () => {
  const staging = list(undefined);
  const local = list("local");
  assert.ok(local.tests > 0);
  assert.ok(local.tests < staging.tests);
  assert.match(local.text, CAP_ALERTS);
  assert.doesNotMatch(local.text, ADMIN_SIGNIN);
  assert.doesNotMatch(local.text, PRINTIX);
});
