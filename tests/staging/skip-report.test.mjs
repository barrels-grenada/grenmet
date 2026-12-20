import assert from "node:assert/strict";
import { test } from "node:test";
import {
  formatSkipReport,
  gateViolations,
  missingSecretKind,
  secretSkips,
} from "./skip-report.ts";

const ACCOUNT_REASON =
  "STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD are not set (#4343, review by 2027-01-31)";
const ADMIN_REASON =
  "STAGING_ADMIN_EMAIL and STAGING_ADMIN_PASSWORD are not set (skipped locally; fails with STAGING_REQUIRE_ADMIN_ACCOUNT=1, #4343)";
const SKIPS = [
  { reason: ACCOUNT_REASON, title: "signed-in > opens the account" },
  { reason: ADMIN_REASON, title: "admin-people > lists people" },
  { reason: "hr.staging is not deployed yet", title: "hr > sign-in" },
  { reason: "", title: "no reason" },
];

test("classifies a missing-secret reason by the secret it names", () => {
  assert.equal(missingSecretKind(ACCOUNT_REASON), "account");
  assert.equal(missingSecretKind(ADMIN_REASON), "admin");
  assert.equal(missingSecretKind("hr.staging is not deployed yet"), undefined);
  assert.equal(missingSecretKind(""), undefined);
});

test("lists only the skips caused by a missing secret", () => {
  const found = secretSkips(SKIPS);
  assert.deepEqual(
    found.map((skip) => skip.kind),
    ["account", "admin"]
  );
});

test("a required secret turns its skips into gate violations", () => {
  const found = secretSkips(SKIPS);
  assert.equal(
    gateViolations(found, { requireAccount: false, requireAdminAccount: false })
      .length,
    0
  );
  assert.deepEqual(
    gateViolations(found, {
      requireAccount: true,
      requireAdminAccount: false,
    }).map((skip) => skip.kind),
    ["account"]
  );
  assert.equal(
    gateViolations(found, { requireAccount: true, requireAdminAccount: true })
      .length,
    2
  );
});

test("the report names each journey, says whether the run requires it, and says FAILED", () => {
  const found = secretSkips(SKIPS);
  const text = formatSkipReport(found, {
    requireAccount: true,
    requireAdminAccount: false,
  });
  assert.ok(text.includes("signed-in > opens the account"));
  assert.ok(text.includes("REQUIRED in this run"));
  assert.ok(text.includes("not required in this run"));
  assert.ok(text.includes("FAILED: 1 journey"));
  assert.equal(
    formatSkipReport([], { requireAccount: true, requireAdminAccount: true }),
    ""
  );
  assert.ok(
    !formatSkipReport(found, {
      requireAccount: false,
      requireAdminAccount: false,
    }).includes("FAILED")
  );
});
