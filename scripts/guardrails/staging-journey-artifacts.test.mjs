import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  isStagingDomain,
  SIGNED_IN_ARTIFACTS,
  signedInSpecMatchers,
  usesSignedInFixture,
} from "../../tests/staging/journey-policy.ts";
import { fillSecret } from "../../tests/staging/secret-fill.ts";

// Pins the staging journeys' routing (#2902 review): every spec that signs in
// with a test account records no traces, screenshots or video, and the staging
// run refuses any domain outside staging.barrels.gd.

const STAGING_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../tests/staging"
);
const FIELD_NAMED = /the password field/u;
const DESKTOP_IGNORES_SIGNED_IN =
  /name: "desktop",[\s\S]*?testIgnore: signedInSpecs,/u;
const SIGNED_IN_NO_ARTIFACTS =
  /name: "signed-in",[\s\S]*?\.\.\.SIGNED_IN_ARTIFACTS[\s\S]*?testMatch: signedInSpecs,/u;
const SIGNED_IN_SPECS = [
  "signed-in.spec.ts",
  "account-profile-security.spec.ts",
  "a11y.spec.ts",
  "admin-sign-in.signed-in.spec.ts",
  "admin-people.signed-in.spec.ts",
  "admin-audit.signed-in.spec.ts",
  "gms-forecasts-desk.signed-in.spec.ts",
];
const SIGNED_OUT_SPECS = [
  "cap-desk-signed-out.spec.ts",
  "gmsdash-signed-out.spec.ts",
  "products.spec.ts",
  "public.spec.ts",
];

const read = (name) => readFileSync(join(STAGING_DIR, name), "utf8");

test("every signed-in staging spec is routed to the artifact-free project", () => {
  for (const name of SIGNED_IN_SPECS) {
    assert.equal(usesSignedInFixture(read(name)), true, name);
  }
});

test("signed-out staging specs keep the default artifacts", () => {
  for (const name of SIGNED_OUT_SPECS) {
    assert.equal(usesSignedInFixture(read(name)), false, name);
  }
});

test("a new spec that destructures an account or calls a sign-in helper is routed", () => {
  const withAccount = `test("x", async ({ page, account }) => {});`;
  const withAdmin = `test("x", async ({\n  page,\n  adminAccount,\n}) => {});`;
  const withHelper = "await signInWithPassword(page, account);";
  const openAdmin = `await openAdminConsole(page, a, d, "/people");`;
  for (const source of [withAccount, withAdmin, withHelper, openAdmin]) {
    assert.equal(usesSignedInFixture(source), true, source);
  }
});

test("the signed-in project records no trace, screenshot or video", () => {
  assert.deepEqual(SIGNED_IN_ARTIFACTS, {
    trace: "off",
    screenshot: "off",
    video: "off",
  });
});

test("STAGING_DOMAIN must be staging.barrels.gd or a subdomain of it", () => {
  for (const domain of ["staging.barrels.gd", "admin.staging.barrels.gd"]) {
    assert.equal(isStagingDomain(domain), true, domain);
  }
  for (const domain of [
    "",
    "barrels.gd",
    "barrels.gd.evil.example",
    "staging.barrels.gd.evil.example",
    "xstaging.barrels.gd",
    "example.com",
    "evil.com/.staging.barrels.gd",
    "staging.barrels.gd#x",
    "staging.barrels.gd?x=1",
    "user@staging.barrels.gd",
    "staging.barrels.gd.",
  ]) {
    assert.equal(isStagingDomain(domain), false, domain);
  }
});

test("the config routes every signed-in spec and no signed-out one", () => {
  const specs = readdirSync(STAGING_DIR)
    .filter((name) => name.endsWith(".spec.ts"))
    .map((name) => ({ name, source: read(name) }));
  const matchers = signedInSpecMatchers(specs);
  for (const { name, source } of specs) {
    const routed = matchers.some((matcher) =>
      matcher.test(join(STAGING_DIR, name))
    );
    assert.equal(routed, usesSignedInFixture(source), name);
  }
  // A path that only shares a suffix with a spec name is not routed.
  assert.equal(
    matchers.some((matcher) => matcher.test("/x/not-signed-in.spec.ts")),
    false
  );
});

test("a failed secret fill never shows the value, and no fill step records it", async () => {
  // Built at runtime so no secret-shaped literal sits in the source.
  const secret = ["correct", "horse", "battery", "9xq"].join("-");
  const calls = [];
  const target = {
    waitFor: () => Promise.resolve(),
    evaluate: (_fn, value) => {
      calls.push("evaluate");
      return Promise.reject(
        new Error(`Timeout 30000ms exceeded while evaluating "${value}"`)
      );
    },
    fill: () => {
      calls.push("fill");
      return Promise.resolve();
    },
  };
  await assert.rejects(
    fillSecret(target, secret, "the password field"),
    (error) => {
      assert.equal(error.message.includes(secret), false, error.message);
      assert.match(error.message, FIELD_NAMED);
      return true;
    }
  );
  // Playwright's fill() would record a `Fill "<value>"` step in the report.
  assert.deepEqual(calls, ["evaluate"]);
});

test("the config ignores signed-in specs on desktop and records no artifacts on signed-in", () => {
  const config = readFileSync(
    join(STAGING_DIR, "playwright.config.ts"),
    "utf8"
  );
  assert.match(config, DESKTOP_IGNORES_SIGNED_IN);
  assert.match(config, SIGNED_IN_NO_ARTIFACTS);
});
