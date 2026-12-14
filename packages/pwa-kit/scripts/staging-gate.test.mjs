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
import {
  basicCredentials,
  handle,
  parseCredentials,
} from "./staging-gate-worker.mjs";

const RE_0 = /X-Frame-Options: DENY/u;
const REALM = /GrenMet staging/u;
const PRODUCTION_API_REFUSAL = /production API/u;
const SCRIPT = fileURLToPath(new URL("./staging-gate.mjs", import.meta.url));
const SECRET = "probe:staging-test-password-01";
const basic = (text) => `Basic ${Buffer.from(text).toString("base64")}`;
const assets = {
  fetch: () =>
    new Response("<!doctype html>app", {
      headers: { "Content-Type": "text/html" },
    }),
};
const call = (headers, secret = SECRET) =>
  handle(new Request("https://x.staging.barrels.gd/", { headers }), {
    ASSETS: assets,
    STAGING_BASIC_AUTH: secret,
  });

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

test("a staging build gets the worker and noindex once", () => {
  const dir = app();
  const env = {
    CF_PAGES: "1",
    CF_PAGES_BRANCH: "staging",
    NEXT_PUBLIC_API_URL: "https://api.staging.barrels.gd",
  };
  assert.equal(applyStagingGate(dir, env), true);
  assert.equal(applyStagingGate(dir, env), true);
  assert.match(readFileSync(join(dir, "out/_worker.js"), "utf8"), REALM);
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

test("the worker answers 401 with the realm and no password", async () => {
  const response = await call({});
  assert.equal(response.status, 401);
  assert.equal(
    response.headers.get("WWW-Authenticate"),
    'Basic realm="GrenMet staging", charset="UTF-8"'
  );
  assert.equal(response.headers.get("X-Robots-Tag"), "noindex, nofollow");
});

test("the worker refuses a wrong password and malformed headers", async () => {
  assert.equal(
    (await call({ Authorization: basic("probe:wrong") })).status,
    401
  );
  assert.equal((await call({ Authorization: "Basic !!!" })).status, 401);
  assert.equal((await call({ Authorization: "Bearer abc" })).status, 401);
});

test("the worker serves the app with the right password and sets noindex", async () => {
  const response = await call({ Authorization: basic(SECRET) });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "<!doctype html>app");
  assert.equal(response.headers.get("X-Robots-Tag"), "noindex, nofollow");
});

test("the worker accepts any listed entry", async () => {
  const both = `a:one-pass-01,${SECRET}`;
  assert.equal(
    (await call({ Authorization: basic(SECRET) }, both)).status,
    200
  );
  assert.equal(
    (await call({ Authorization: basic("a:one-pass-01") }, both)).status,
    200
  );
});

test("the worker fails closed without credentials", async () => {
  for (const secret of [null, "", ":only-password", "no-colon"]) {
    const response = await call({ Authorization: basic(SECRET) }, secret);
    assert.equal(response.status, 503);
  }
});

test("credential parsing helpers", () => {
  assert.deepEqual(parseCredentials(" a:b , c:d "), ["a:b", "c:d"]);
  assert.equal(basicCredentials(basic("u:p")), "u:p");
  assert.equal(basicCredentials(undefined), null);
});
