// Static order checks for the auth journeys' journey-stack guard (#3586 review).
// Every spec that sends a real credential or requests an emailed code calls
// requireJourneyApi() before its first fill or navigation, and the auth server is
// started against the same API origin the guard probes.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { resolveJourneyOrigins } from "../../apps/web/auth/e2e/env.ts";

const E2E = new URL("../../apps/web/auth/e2e/", import.meta.url);
const CONFIG = new URL(
  "../../apps/web/auth/playwright.config.ts",
  import.meta.url
);
const GUARD = "requireJourneyApi()";
const AUTH_API_PIN = /AUTH_API_URL: AUTH_API_ORIGIN/u;
const NO_REUSE = /reuseExistingServer: false/u;
const INVALID_AUTH_PORT = /E2E_AUTH_PORT must be a decimal port/u;
const SAME_PORT = /must be different/u;
const CREDENTIAL_SPECS = [
  "sign-in.spec.ts",
  "two-step.spec.ts",
  "sign-up-two-step.spec.ts",
  "mail-catcher.spec.ts",
  "passkey.spec.ts",
];

function firstIndex(text, needle) {
  return text.indexOf(needle);
}

for (const name of CREDENTIAL_SPECS) {
  test(`${name} calls the journey guard before its first fill or navigation`, async () => {
    const text = await readFile(new URL(name, E2E), "utf8");
    const guard = firstIndex(text, GUARD);
    assert.notEqual(guard, -1, `${name} never calls ${GUARD}`);
    for (const action of [".fill(", ".goto(", ".click("]) {
      const at = firstIndex(text, action);
      if (at !== -1)
        assert.ok(guard < at, `${name}: ${action} before ${GUARD}`);
    }
  });
}

test("sign-in guards every test in its describe block with a beforeEach", async () => {
  const text = await readFile(new URL("sign-in.spec.ts", E2E), "utf8");
  const hook = firstIndex(text, "test.beforeEach(");
  assert.notEqual(hook, -1, "sign-in.spec.ts has no beforeEach guard");
  assert.ok(hook < firstIndex(text, "test("), "the guard hook follows a test");
});

test("the auth server is started against the API origin the guard probes", async () => {
  const config = await readFile(CONFIG, "utf8");
  assert.match(config, AUTH_API_PIN);
  const url = config.indexOf("url: AUTH_ORIGIN,");
  const pinned = config.indexOf("AUTH_API_URL: AUTH_API_ORIGIN");
  assert.ok(
    url >= 0 && pinned > url,
    "the Auth server must pin its API origin"
  );
  const serverBlock = config.slice(url, pinned);
  assert.match(serverBlock, NO_REUSE);
});

test("Auth journey origins preserve the default ports and support loopback overrides", () => {
  assert.deepEqual(resolveJourneyOrigins({}), {
    authPort: 3000,
    accountPort: 3018,
    authOrigin: "http://localhost:3000",
    accountOrigin: "http://localhost:3018",
    isolated: false,
  });
  assert.deepEqual(resolveJourneyOrigins({ E2E_AUTH_PORT: "3400" }), {
    authPort: 3400,
    accountPort: 3018,
    authOrigin: "http://localhost:3400",
    accountOrigin: "http://localhost:3018",
    isolated: true,
  });
  const both = resolveJourneyOrigins({
    E2E_AUTH_PORT: "3400",
    E2E_ACCOUNT_PORT: "3418",
  });
  assert.equal(both.authOrigin, "http://localhost:3400");
  assert.equal(both.accountOrigin, "http://localhost:3418");
  assert.equal(both.isolated, true);
});

test("Auth journey ports reject invalid numbers and overlapping listeners", () => {
  for (const E2E_AUTH_PORT of ["", "0", "-1", "65536", "not-a-port"]) {
    assert.throws(
      () => resolveJourneyOrigins({ E2E_AUTH_PORT }),
      INVALID_AUTH_PORT
    );
  }
  assert.throws(
    () => resolveJourneyOrigins({ E2E_ACCOUNT_PORT: "3000" }),
    SAME_PORT
  );
});
