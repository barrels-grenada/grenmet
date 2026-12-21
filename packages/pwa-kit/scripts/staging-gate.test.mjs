// Run: node --test packages/pwa-kit/scripts/staging-gate.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  applyStagingGate,
  headersWithNoindex,
  isStagingBuild,
} from "./staging-gate.mjs";

const RE_0 = /X-Frame-Options: DENY/u;
const PRODUCTION_API_REFUSAL = /production API/u;
const SCRIPT = fileURLToPath(new URL("./staging-gate.mjs", import.meta.url));
function app() {
  const dir = mkdtempSync(join(tmpdir(), "staging-gate-"));
  mkdirSync(join(dir, "out"));
  writeFileSync(join(dir, "out/_headers"), "/*\n  X-Frame-Options: DENY\n");
  return dir;
}

test("only staging builds are gated", () => {
  assert.equal(
    isStagingBuild({ CF_PAGES: "1", CF_PAGES_BRANCH: "staging" }),
    true
  );
  assert.equal(isStagingBuild({ STAGING_GATE: "1" }), true);
  assert.equal(
    isStagingBuild({ CF_PAGES: "1", CF_PAGES_BRANCH: "main" }),
    false
  );
  assert.equal(isStagingBuild({}), false);
});

test("a production build gets no worker and no header change", () => {
  const dir = app();
  const env = {
    CF_PAGES: "1",
    CF_PAGES_BRANCH: "main",
    NEXT_PUBLIC_API_URL: "https://api.barrels.gd",
  };
  assert.equal(applyStagingGate(dir, env), false);
  assert.equal(existsSync(join(dir, "out/_worker.js")), false);
  assert.equal(
    readFileSync(join(dir, "out/_headers"), "utf8"),
    "/*\n  X-Frame-Options: DENY\n"
  );
});

test("a staging build gets noindex once and no worker", () => {
  const dir = app();
  const env = {
    CF_PAGES: "1",
    CF_PAGES_BRANCH: "staging",
    NEXT_PUBLIC_API_URL: "https://api.staging.barrels.gd",
  };
  assert.equal(applyStagingGate(dir, env), true);
  assert.equal(applyStagingGate(dir, env), true);
  assert.equal(existsSync(join(dir, "out/_worker.js")), false);
  const headers = readFileSync(join(dir, "out/_headers"), "utf8");
  assert.equal(headers.split("X-Robots-Tag").length, 2);
  assert.match(headers, RE_0);
});

test("a gated build that calls the production API is refused", () => {
  const dir = app();
  assert.throws(
    () =>
      applyStagingGate(dir, {
        STAGING_GATE: "1",
        VITE_API_URL: "https://api.barrels.gd",
      }),
    PRODUCTION_API_REFUSAL
  );
  const run = spawnSync(process.execPath, [SCRIPT], {
    cwd: dir,
    env: {
      PATH: process.env.PATH,
      STAGING_GATE: "1",
      VITE_API_URL: "https://api.barrels.gd",
    },
    encoding: "utf8",
  });
  assert.equal(run.status, 1);
});

test("headersWithNoindex keeps an existing header", () => {
  const text = "/*\n  X-Robots-Tag: noindex\n";
  assert.equal(headersWithNoindex(text), text);
});
