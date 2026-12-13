// Static order checks for the auth journeys' journey-stack guard (#3586 review).
// Every spec that sends a real credential or requests an emailed code calls
// requireJourneyApi() before its first fill or navigation, and the auth server is
// started against the same API origin the guard probes.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const E2E = new URL("../../apps/web/auth/e2e/", import.meta.url);
const CONFIG = new URL(
  "../../apps/web/auth/playwright.config.ts",
  import.meta.url
);
const GUARD = "requireJourneyApi()";
const AUTH_API_PIN = /AUTH_API_URL: AUTH_API_ORIGIN/u;
const NO_REUSE = /reuseExistingServer: false/u;
const CREDENTIAL_SPECS = [
  "sign-in.spec.ts",
  "two-step.spec.ts",
  "sign-up-two-step.spec.ts",
  "mail-catcher.spec.ts",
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
  const serverBlock = config.slice(
    config.indexOf('url: "http://localhost:3000"'),
    config.indexOf("AUTH_API_URL: AUTH_API_ORIGIN")
  );
  assert.match(serverBlock, NO_REUSE);
});
