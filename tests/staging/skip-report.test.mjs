import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allSkipped,
  formatSkipReport,
  formatSummary,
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

test("a run where every journey skipped is flagged in the summary", () => {
  assert.equal(allSkipped({ passed: 0, skipped: 5, total: 5 }), true);
  assert.equal(allSkipped({ passed: 1, skipped: 4, total: 5 }), false);
  assert.equal(allSkipped({ passed: 0, skipped: 0, total: 0 }), false);
  const text = formatSummary({ passed: 0, skipped: 5, total: 5 }, "report");
  assert.ok(text.includes("every journey skipped"));
  assert.ok(text.includes("report"));
  assert.ok(
    !formatSummary({ passed: 3, skipped: 1, total: 4 }, "").includes("WARNING")
  );
});

test("the report says which skips are accepted and which block the release", () => {
  const found = secretSkips(SKIPS);
  const flags = { requireAccount: false, requireAdminAccount: false };
  const accepted = [
    {
      journey: "admin-people > lists people",
      issue: 4343,
      reviewBy: "2027-01-31",
    },
  ];
  const text = formatSkipReport(found, flags, accepted, "2027-01-31");
  assert.ok(
    text.includes(
      "- admin-people > lists people [accepted skip: #4343, review by 2027-01-31]"
    )
  );
  assert.ok(
    text.includes(
      "- signed-in > opens the account [NOT an accepted skip: release readiness will say NOT READY]"
    )
  );
});

test("an accepted skip past its review date is not labelled accepted", () => {
  const found = secretSkips(SKIPS);
  const flags = { requireAccount: false, requireAdminAccount: false };
  const accepted = [
    {
      journey: "admin-people > lists people",
      issue: 4343,
      reviewBy: "2027-01-31",
    },
  ];
  assert.ok(
    formatSkipReport(found, flags, accepted, "2027-02-01").includes(
      "- admin-people > lists people [NOT an accepted skip: review date 2027-01-31 passed, #4343]"
    )
  );
});

test("an impossible or far review date is not labelled accepted", () => {
  const found = secretSkips(SKIPS);
  const flags = { requireAccount: false, requireAdminAccount: false };
  for (const reviewBy of ["9999-99-99", "2027-02-31", "2027-12-31"])
    assert.ok(
      !formatSkipReport(
        found,
        flags,
        [{ journey: "admin-people > lists people", issue: 4343, reviewBy }],
        "2027-01-31"
      ).includes("[accepted skip"),
      reviewBy
    );
});

test("a date that cannot be read labels nothing accepted", () => {
  const found = secretSkips(SKIPS);
  const flags = { requireAccount: false, requireAdminAccount: false };
  const accepted = [
    {
      journey: "admin-people > lists people",
      issue: 4343,
      reviewBy: "2027-01-31",
    },
  ];
  for (const today of ["", "soon", "2027-02-31"])
    assert.ok(
      !formatSkipReport(found, flags, accepted, today).includes(
        "[accepted skip"
      ),
      today
    );
});
