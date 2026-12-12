import assert from "node:assert/strict";
import test from "node:test";

const INVALID_SHARED_ROUTING = /Invalid shared Sentry routing/u;

test("staging stays disabled even when provider settings were previously verified", () => {
  const data = readCatalogue();
  for (const service of data.services) {
    assert.equal(service.environments.staging.analytics.ga4, null);
    assert.equal(service.environments.staging.analytics.posthog, null);
  }
  assert.deepEqual(validateCatalogue(data), []);
  const service = data.services.find((entry) => entry.id === "gms");
  service.environments.staging.analytics = {
    ...service.environments.production.analytics,
  };
  assert.ok(
    validateCatalogue(data).some((failure) =>
      failure.includes("Non-production analytics")
    )
  );
});

import { readCatalogue, validateCatalogue } from "./catalogue.mjs";

test("all services have isolated dev/staging/production coverage", () => {
  const data = readCatalogue();
  assert.deepEqual(validateCatalogue(data), []);
  assert.equal(data.services.length, 25);
  assert.equal(
    data.services.filter(
      (s) => s.environments.production.availability.kind === "direct"
    ).length,
    14
  );
});
test("rejects cross-owner and cross-environment analytics destinations", () => {
  const data = readCatalogue();
  for (const id of ["elections", "gms"]) {
    const config = data.services.find((s) => s.id === id).environments
      .production.analytics;
    Object.assign(config, {
      ga4: "G-SHARED",
      retentionVerified: true,
      accessVerified: true,
    });
  }
  assert.ok(validateCatalogue(data).some((f) => f.includes("Shared provider")));
  data.services[0].environments.staging.origin = "https://barrels.gd";
  assert.ok(validateCatalogue(data).some((f) => f.includes("Staging origin")));
});
test("rejects false delivery claims and staff GA4", () => {
  const data = readCatalogue();
  const entry = data.services.find((s) => s.id === "auth").environments
    .production;
  entry.analytics.ga4 = "G-STAFF";
  entry.sentry.status = "delivery-verified";
  assert.ok(validateCatalogue(data).some((f) => f.includes("Non-public")));
  assert.ok(
    validateCatalogue(data).some((f) => f.includes("Missing delivery"))
  );
});

test("unmapped applications never inherit existing provider credentials", async () => {
  const { buildConfig } = await import("./build-config.mjs");
  assert.deepEqual(buildConfig("elections", "development"), {
    sentry_dsn: "",
    sentry_project: "",
  });
  assert.throws(() => buildConfig("missing", "production"));
});

test("existing Sentry routing preserves environment isolation without fallback", async () => {
  const { buildConfig } = await import("./build-config.mjs");
  const data = readCatalogue();
  const secrets = {
    SENTRY_DSN_STAGING: "https://stage@example.test/1",
    SENTRY_DSN_PRODUCTION: "https://prod@example.test/2",
  };
  for (const environment of ["staging", "production"]) {
    assert.equal(
      buildConfig("elections", environment, data, secrets).sentry_dsn,
      secrets[`SENTRY_DSN_${environment.toUpperCase()}`]
    );
    assert.equal(
      buildConfig("auth", environment, data, secrets).sentry_dsn,
      secrets[`SENTRY_DSN_${environment.toUpperCase()}`]
    );
    assert.equal(
      buildConfig("auth", environment, data, secrets).sentry_project,
      `grenmet-${environment}`
    );
  }
  assert.equal(
    buildConfig("auth", "staging", data, {
      SENTRY_DSN_PRODUCTION: secrets.SENTRY_DSN_PRODUCTION,
    }).sentry_dsn,
    ""
  );
  assert.equal(
    buildConfig("personal", "staging", data, secrets).sentry_dsn,
    ""
  );
  data.services.find(
    (s) => s.id === "auth"
  ).environments.staging.sentry.secretRef = "SENTRY_DSN_PRODUCTION";
  assert.throws(
    () => buildConfig("auth", "staging", data, secrets),
    INVALID_SHARED_ROUTING
  );
});
