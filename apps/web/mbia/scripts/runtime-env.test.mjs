import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PUBLIC_ENV_KEYS as UI_KEYS,
  publicEnvScript as uiScript,
} from "@barrelsgd/ui/lib/public-env";
import { buildRuntimeEnv } from "./pages-headers.mjs";
import { PUBLIC_ENV_KEYS, publicEnvScript } from "./runtime-env.mjs";
import { isRuntimeEnvRequest } from "./serve-out.mjs";

const FROZEN_VALUES = /Object\.freeze\((\{.*\})\);/u;
const NOT_WRITTEN = /no-secret|UNLISTED|DATABASE/u;
const NO_POSTHOG_KEY = /POSTHOG_KEY/u;
/** The settings object a script publishes. */
function published(script) {
  const match = FROZEN_VALUES.exec(script);
  assert.ok(match, "the script freezes a settings object");
  return JSON.parse(match[1]);
}

const POSTHOG_KEY = "phc_testkey12345678";
const SOURCE = {
  NEXT_PUBLIC_API_URL: "https://api.staging.barrels.gd",
  NEXT_PUBLIC_POSTHOG_KEY: POSTHOG_KEY,
  NEXT_PUBLIC_POSTHOG_HOST: "https://us.i.posthog.com",
  NEXT_PUBLIC_RELEASE: "abc123",
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: "turnstile-test-site-key-01",
};

test("the keys and the script match the ones the server apps serve", () => {
  assert.deepEqual(PUBLIC_ENV_KEYS, [...UI_KEYS]);
  assert.equal(publicEnvScript(SOURCE), uiScript(SOURCE));
});

test("only NEXT_PUBLIC keys on the list are written, never another setting", () => {
  const script = publicEnvScript({
    ...SOURCE,
    NEXT_PUBLIC_UNLISTED: "no",
    DATABASE_PASSWORD: "no-secret",
    SIGNAL_SSO_CLIENT_SECRET: "no-secret",
  });
  assert.doesNotMatch(script, NOT_WRITTEN);
  for (const [key, value] of Object.entries(SOURCE)) {
    assert.ok(script.includes(`"${key}":"${value}"`), key);
  }
});

test("a PostHog value that is not a project key is never published", () => {
  assert.doesNotMatch(
    publicEnvScript({ NEXT_PUBLIC_POSTHOG_KEY: "personal-api-key-1234567" }),
    NO_POSTHOG_KEY
  );
});

test("the Pages build writes the branch's API origin and keeps the other variables", () => {
  const script = buildRuntimeEnv({
    CF_PAGES_BRANCH: "main",
    NEXT_PUBLIC_POSTHOG_KEY: POSTHOG_KEY,
  });
  const values = published(script);
  assert.equal(
    new URL(values.NEXT_PUBLIC_API_URL).origin,
    "https://api.barrels.gd"
  );
  assert.equal(values.NEXT_PUBLIC_POSTHOG_KEY, POSTHOG_KEY);
  assert.equal(
    new URL(published(buildRuntimeEnv({})).NEXT_PUBLIC_API_URL).origin,
    "https://api.staging.barrels.gd",
    "non-main builds use staging"
  );
});

test("only /runtime-env.js, with or without a query, is answered by the generator", () => {
  assert.equal(isRuntimeEnvRequest("/runtime-env.js"), true);
  assert.equal(isRuntimeEnvRequest("/runtime-env.js?v=1"), true);
  assert.equal(isRuntimeEnvRequest("/runtime-env.json"), false);
  assert.equal(isRuntimeEnvRequest("/a/runtime-env.js"), false);
});
