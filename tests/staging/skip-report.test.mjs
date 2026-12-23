import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import reporterModule from "./safe-list-reporter.ts";
import {
  allSkipped,
  checkReleaseGate,
  formatSkipReport,
  formatSummary,
  gateViolations,
  missingSecretKind,
  secretSkips,
  stagingRequirements,
} from "./skip-report.ts";

// Playwright also loads this file in the staging run, and there the default
// import of a TypeScript module is the module itself, not the class.
const SafeListReporter = reporterModule.default ?? reporterModule;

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

const GATE = {
  STAGING_REQUIRE_ACCOUNT: "1",
  STAGING_E2E_EMAIL: "private-input",
  STAGING_E2E_PASSWORD: "private-input",
  STAGING_E2E_TOTP_SECRET: "private-input",
};
const EXCEPTION = {
  journey: "admin-people > lists people",
  issue: 4343,
  reviewBy: "2027-01-31",
  why: "The admin account is not provisioned.",
};

test("only the deployed gate requires staging credentials", () => {
  for (const env of [
    { CI: "true" },
    { ...GATE, STAGING_TARGET: "local" },
    { ...GATE, SITE_SMOKE: "production" },
  ]) {
    assert.equal(stagingRequirements(env).releaseGate, false);
  }
  const flags = stagingRequirements({
    ...GATE,
    STAGING_E2E_PASSWORD: "",
    STAGING_ADMIN_PASSWORD: "private-input",
  });
  assert.equal(flags.releaseGate, true);
  assert.deepEqual(flags.missing, [
    "STAGING_E2E_PASSWORD",
    "STAGING_ADMIN_EMAIL",
    "STAGING_ADMIN_TOTP_SECRET",
  ]);
  assert.ok(!JSON.stringify(flags).includes("private-input"));
});

function failures({ accepted = [EXCEPTION], env = GATE, skips = SKIPS } = {}) {
  return checkReleaseGate({
    accepted,
    flags: stagingRequirements(env),
    planned: new Set(SKIPS.map((skip) => skip.title)),
    skips,
    today: "2027-01-31",
  }).join("\n");
}

test("every unlisted skip fails regardless of the annotation", () => {
  const text = failures();
  for (const index of [0, 2, 3]) assert.ok(text.includes(SKIPS[index].title));
  assert.ok(!text.includes(EXCEPTION.journey));
  assert.equal(failures({ skips: [SKIPS[1]] }), "");
  assert.equal(failures({ skips: [] }), "");
});

test("exceptions need a reason, a current review and a known title", () => {
  for (const change of [
    { why: "  " },
    { why: undefined },
    { reviewBy: "soon" },
    { journey: "renamed" },
  ]) {
    const entry = { ...EXCEPTION, ...change };
    const text = failures({ accepted: [entry], skips: [] });
    assert.ok(text.includes(entry.journey));
  }
});

test("a review date counts only when its journey skips", () => {
  for (const reviewBy of ["2027-01-30", "2027-12-31"]) {
    const accepted = [{ ...EXCEPTION, reviewBy }];
    assert.equal(failures({ accepted, skips: [] }), "", reviewBy);
    assert.ok(
      failures({ accepted, skips: [SKIPS[1]] }).includes(EXCEPTION.journey),
      reviewBy
    );
  }
});

test("a listed skip cannot waive required credentials", () => {
  const env = { ...GATE, STAGING_REQUIRE_ADMIN_ACCOUNT: "1" };
  assert.ok(failures({ env }).includes(EXCEPTION.journey));
  const text = failures({ env, skips: [] });
  assert.ok(text.includes("STAGING_ADMIN_EMAIL"));
  assert.ok(text.includes("STAGING_ADMIN_PASSWORD"));
});

test("a manual rehearsal needs a matching exception only in the gate", () => {
  const title = "signed-in > printix-rehearsal.spec.ts > rehearsal";
  const input = {
    flags: stagingRequirements(GATE),
    planned: new Set([title]),
    skips: [{ title, reason: "set PRINTIX_REHEARSAL=1 and PRINTIX_TOTP_FILE" }],
    today: "2027-01-31",
  };
  const accepted = [{ ...EXCEPTION, journey: title, why: "Manual" }];
  assert.deepEqual(checkReleaseGate({ ...input, accepted }), []);
  const text = checkReleaseGate({ ...input, accepted: [] }).join("\n");
  assert.ok(text.includes(title));
  assert.ok(text.includes("PRINTIX_REHEARSAL"));
  const local = { ...input, flags: stagingRequirements({}), accepted: [] };
  assert.deepEqual(checkReleaseGate(local), []);
});

const PARKED_LIST = fileURLToPath(
  new URL("../../scripts/ops/parked-journeys.json", import.meta.url)
);

function report(
  t,
  env,
  reason,
  status = "skipped",
  { file = "desk.spec.ts", parkedFile } = {}
) {
  let output = "";
  const write = t.mock.method(process.stdout, "write", (chunk) => {
    output += chunk;
    return true;
  });
  const journey = {
    annotations: [{ type: "skip", description: reason }],
    id: "desk",
    location: { file },
    outcome: () => "skipped",
    parent: { project: () => ({ name: "signed-in" }) },
    results: status ? [{ status, errors: [] }] : [],
    titlePath: () => ["", "signed-in", file, "opens the desk"],
  };
  const reporter = new SafeListReporter({
    parkedFile,
    skips: stagingRequirements(env),
  });
  const rootDir = fileURLToPath(new URL(".", import.meta.url));
  reporter.onBegin({ rootDir }, { allTests: () => [journey] });
  if (status) reporter.onTestEnd(journey, journey.results[0]);
  const verdict = reporter.onEnd({ status: "passed" });
  write.mock.restore();
  return { output, status: verdict.status };
}

test("the reporter fails an unlisted skip and withholds its reason", (t) => {
  const { output, status } = report(t, GATE, "private-input");
  assert.equal(status, "failed");
  assert.ok(output.includes("FAILED"));
  assert.ok(output.includes("signed-in > desk.spec.ts > opens the desk"));
  assert.ok(!output.includes("private-input"));
  assert.ok(!output.includes("run passed"));
});

test("a missing credential fails even when a spec threw", (t) => {
  const env = { ...GATE, STAGING_E2E_PASSWORD: "" };
  const { output, status } = report(t, env, "", "failed");
  assert.equal(status, "failed");
  assert.ok(output.includes("FAILED: Missing STAGING_E2E_PASSWORD"));
  assert.ok(output.includes("opens the desk"));
  assert.ok(!output.includes("private-input"));
});

test("a parked product's skipped or unrun journey does not stop the gate", (t) => {
  for (const status of ["skipped", undefined]) {
    const { output, status: verdict } = report(t, GATE, "", status, {
      file: "games-bingo.spec.ts",
      parkedFile: PARKED_LIST,
    });
    assert.equal(verdict, "passed", String(status));
    assert.ok(!output.includes("FAILED"), output);
  }
});

test("a parked product's journey does not waive missing credentials", (t) => {
  const env = { ...GATE, STAGING_E2E_PASSWORD: "" };
  const { output, status } = report(t, env, "", "skipped", {
    file: "games-bingo.spec.ts",
    parkedFile: PARKED_LIST,
  });
  assert.equal(status, "failed");
  assert.ok(output.includes("FAILED: Missing STAGING_E2E_PASSWORD"));
});

test("a developer sees the account reason and can still skip", (t) => {
  const { output, status } = report(t, {}, ACCOUNT_REASON);
  assert.equal(status, "passed");
  assert.ok(output.includes("STAGING_E2E_EMAIL / STAGING_E2E_PASSWORD"));
  assert.ok(!output.includes("FAILED"));
});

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
  const accepted = [EXCEPTION];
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
  const accepted = [EXCEPTION];
  assert.ok(
    formatSkipReport(found, flags, accepted, "2027-02-01").includes(
      "- admin-people > lists people [NOT an accepted skip: review date 2027-01-31 passed, #4343]"
    )
  );
});

test("an impossible or far review date is not labelled accepted", () => {
  const found = secretSkips(SKIPS);
  const flags = { requireAccount: false, requireAdminAccount: false };
  for (const reviewBy of ["9999-99-99", "2027-02-31", "2027-12-31"]) {
    const accepted = [{ ...EXCEPTION, reviewBy }];
    assert.ok(
      !formatSkipReport(found, flags, accepted, "2027-01-31").includes(
        "[accepted skip"
      ),
      reviewBy
    );
  }
});

test("a date that cannot be read labels nothing accepted", () => {
  const found = secretSkips(SKIPS);
  const flags = { requireAccount: false, requireAdminAccount: false };
  const accepted = [EXCEPTION];
  for (const today of ["", "soon", "2027-02-31"])
    assert.ok(
      !formatSkipReport(found, flags, accepted, today).includes(
        "[accepted skip"
      ),
      today
    );
});
