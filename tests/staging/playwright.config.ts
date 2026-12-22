import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { accountPool } from "../kit/accounts";
import {
  isStagingDomain,
  quarantinedSources,
  SIGNED_IN_ARTIFACTS,
  signedInSpecMatchers,
} from "./journey-policy";
import { parseNetworkProfile } from "./network-profile";
import type { StagingOptions } from "./staging";
import { LOCAL_DOMAIN } from "./staging";

/**
 * STAGING_TARGET=local runs these journeys against the locally built journeys
 * stack (e2e-api.sh and the app builds of e2e.yml): no Cloudflare
 * Access token, no authenticator, the seeded superuser, loopback
 * hosts, and the specs tagged @staging-only left out. Unset, nothing changes.
 */
const localTarget = process.env.STAGING_TARGET === "local";

/** The Cloudflare Access service token for the staging hosts; unset sends nothing. */
function cloudflareAccess(): StagingOptions["cloudflareAccess"] {
  if (localTarget) return undefined;
  const clientId = process.env.CF_ACCESS_CLIENT_ID;
  const clientSecret = process.env.CF_ACCESS_CLIENT_SECRET;
  return clientId && clientSecret ? { clientId, clientSecret } : undefined;
}

/** The seeded journeys superuser; never a staging secret, whatever the shell holds. */
function localAccount(): StagingOptions["account"] {
  return accountPool({
    FIRST_SUPERUSER: process.env.FIRST_SUPERUSER,
    FIRST_SUPERUSER_PASSWORD: process.env.FIRST_SUPERUSER_PASSWORD,
    E2E_API_URL: process.env.E2E_API_URL,
  })[0];
}

function account(): StagingOptions["account"] {
  if (localTarget) return localAccount();
  const email = process.env.STAGING_E2E_EMAIL;
  const password = process.env.STAGING_E2E_PASSWORD;
  // Set when the test account has two-step verification on (#2899).
  const totpSecret = process.env.STAGING_E2E_TOTP_SECRET || undefined;
  return email && password ? { email, password, totpSecret } : undefined;
}

/** The admin console test account (#2902); unset until the owner adds the secrets. */
function adminAccount(): StagingOptions["adminAccount"] {
  if (localTarget) return undefined;
  const email = process.env.STAGING_ADMIN_EMAIL;
  const password = process.env.STAGING_ADMIN_PASSWORD;
  const totpSecret = process.env.STAGING_ADMIN_TOTP_SECRET || undefined;
  return email && password ? { email, password, totpSecret } : undefined;
}

function printixRehearsal(): StagingOptions["printixRehearsal"] {
  if (localTarget) return undefined;
  const totpFile = process.env.PRINTIX_TOTP_FILE;
  if (process.env.PRINTIX_REHEARSAL !== "1" || !totpFile) {
    return undefined;
  }
  const secondGateBrowser =
    process.env.PRINTIX_SECOND_GATE_BROWSER === "chromium"
      ? "chromium"
      : "webkit";
  return { totpFile, secondGateBrowser };
}

const productionOnly = process.env.SITE_SMOKE === "production";
const PRODUCTION_SITE = /@production-site/u;
const QUARANTINE =
  /(?<=^|\s)@quarantine-issue-\d+-until-\d{4}-\d{2}-\d{2}(?=\s|$)/u;
const PRODUCTION_OR_QUARANTINE = new RegExp(
  [PRODUCTION_SITE.source, QUARANTINE.source].join("|"),
  "u"
);

// The grepInvert per mode: CI also skips the dated quarantine tags.
// The local target (STAGING_TARGET=local) also leaves out what needs the real
// edge or an app the journeys stack does not build (@staging-only; the spec
// carries the reason), and always skips the quarantine, in CI or not.
const STAGING_ONLY = /@staging-only/u;
const SKIP_LOCAL_TARGET = new RegExp(
  [STAGING_ONLY.source, PRODUCTION_OR_QUARANTINE.source].join("|"),
  "u"
);
function skipInCi(): RegExp {
  if (localTarget) return SKIP_LOCAL_TARGET;
  return productionOnly ? QUARANTINE : PRODUCTION_OR_QUARANTINE;
}
function skipLocally(): RegExp | undefined {
  if (localTarget) return SKIP_LOCAL_TARGET;
  return productionOnly ? undefined : PRODUCTION_SITE;
}
const SKIP_IN_CI = skipInCi();
const SKIP_LOCALLY = skipLocally();

// NETWORK_PROFILE=slow swaps the projects for one slow phone project (#2905);
// unset, the run selects exactly the tests it always did.
const networkProfile = parseNetworkProfile(process.env.NETWORK_PROFILE);

const stagingDomain = localTarget
  ? LOCAL_DOMAIN
  : (process.env.STAGING_DOMAIN ?? "staging.barrels.gd");
// Refuse before any journey runs: these tests sign in with real test accounts.
if (!(localTarget || isStagingDomain(stagingDomain))) {
  throw new Error(
    `STAGING_DOMAIN must be staging.barrels.gd or a subdomain of it, not "${stagingDomain}"`
  );
}

/**
 * Signed-in specs, decided by their own source (journey-policy.ts). The
 * scripts run from the repository root, so the spec folder is taken from there
 * (the config loads as CommonJS, where import.meta is not available).
 */
const SPEC_DIR = join(process.cwd(), "tests/staging");
const SPEC_FILE = /\.spec\.(?:ts|mts|js|mjs)$/u;
const specs = readdirSync(SPEC_DIR, { recursive: true, encoding: "utf8" })
  .filter((name) => SPEC_FILE.test(name))
  .map((name) => ({
    name,
    source: readFileSync(join(SPEC_DIR, name), "utf8"),
  }));
const signedInSpecs = signedInSpecMatchers(specs);
// Reported as skipped only where grepInvert leaves quarantined tests out. A hand
// run against staging runs them (that is how one gets fixed), so listing them
// there would be false. Readiness reads the CI journeys log only; it never reads
// the production-sites run.
const quarantined =
  (process.env.CI || localTarget) && !productionOnly
    ? quarantinedSources(process.cwd())
    : [];

const PUBLIC_AND_SITES_SPEC = /(?:public|sites)\.spec\.ts/u;
const PUBLIC_SPEC = /public\.spec\.ts/u;

/** One desktop project for the local target; the staging projects otherwise. */
function projects(): NonNullable<
  Parameters<typeof defineConfig>[0]["projects"]
> {
  if (localTarget) {
    return [
      {
        // Signed-in specs record no artifacts, so every spec runs without
        // traces, screenshots or video.
        name: "local",
        use: { ...devices["Desktop Chrome"], ...SIGNED_IN_ARTIFACTS },
      },
    ];
  }
  return networkProfile === "slow"
    ? [
        {
          // Pixel 7 is 412 px wide; the baseline on #2872 is 390 px.
          name: "phone-slow",
          use: {
            ...devices["Pixel 7"],
            viewport: { width: 390, height: 844 },
            networkProfile,
          },
          // Public pages only: signed-in screens are not measured (#2905).
          testMatch: PUBLIC_AND_SITES_SPEC,
          // Two page loads at 400 kbit/s outlast the default 60 s.
          timeout: 120_000,
        },
      ]
    : [
        {
          name: "desktop",
          use: { ...devices["Desktop Chrome"] },
          testIgnore: signedInSpecs,
        },
        {
          name: "phone",
          use: { ...devices["Pixel 7"] },
          // Layout on a phone matters for the public site only.
          testMatch: PUBLIC_SPEC,
        },
        {
          // Every spec that signs in: no traces, screenshots or video (they
          // would capture passwords, codes and page content on failure).
          name: "signed-in",
          // Results of signed-in journeys go where no upload step reads
          // (artifact-guard.test.mjs, #3535). This does NOT keep them out of
          // the HTML report, which copies attachments into its own folder; the
          // report is never uploaded either.
          outputDir: SIGNED_IN_OUTPUT_DIR,
          use: { ...devices["Desktop Chrome"], ...SIGNED_IN_ARTIFACTS },
          testMatch: signedInSpecs,
        },
      ];
}

// Parked-product journeys warn and do not stop a release (#1634). Staging runs
// only: the local target gates pull requests and every journey blocks there.
const LIST_OPTIONS = {
  parkedFile:
    localTarget || productionOnly
      ? undefined
      : join(process.cwd(), "scripts/ops/parked-journeys.json"),
  summaryFile: process.env.GITHUB_STEP_SUMMARY,
};

/**
 * Journeys against the deployed staging stack (owner decision, 11 Nov 2026):
 * run after each staging deploy by .github/workflows/staging-smoke.yml, or by
 * hand with `pnpm e2e:staging` (needs CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET). Read-only: no
 * journey issues, sends or deletes anything.
 */
const SIGNED_IN_OUTPUT_DIR = "test-results-signed-in";

const REQUIRE_FLAGS = {
  requireAccount: process.env.STAGING_REQUIRE_ACCOUNT === "1",
  requireAdminAccount: process.env.STAGING_REQUIRE_ADMIN_ACCOUNT === "1",
  // The GitHub job summary; the skip report writes there (#3535).
  summaryFile: process.env.GITHUB_STEP_SUMMARY,
  // The skips release readiness accepts, so the report can label each one.
  acceptedFile: join(process.cwd(), "scripts/ops/accepted-journey-skips.json"),
};

export default defineConfig<StagingOptions>({
  testDir: ".",
  // With STAGING_SHA set (the Staging Smoke workflow), stop untested when staging
  // serves another commit, and fail as "staging changed" if a deploy lands
  // mid-run (#3063, ADR-0081).
  // Locally the setup checks the journeys-stack marker instead and nothing
  // changes mid-run, so there is no teardown.
  globalSetup: localTarget ? "./global-setup-local.ts" : "./global-setup.mjs",
  globalTeardown: localTarget ? undefined : "./global-teardown.mjs",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  // Flake policy (ADR-0081 step 7, docs/testing.md "Flaky tests"): CI retries
  // twice (no trace here, see `use`); a test that passes only after a
  // retry fails the run (failOnFlakyTests) and gets an issue. Quarantined tests are skipped in CI.
  retries: process.env.CI ? 2 : 0,
  // A run where a test passed only after a retry fails: a retry must not hide an intermittent real failure.
  failOnFlakyTests: Boolean(process.env.CI),
  // Only the full tag form skips a test (check-browser-tests.mjs enforces it).
  // The production Pages sites (@production-site, #3306) are outside the
  // release gate: SITE_SMOKE=production runs only them, anything else skips them.
  grep: productionOnly ? PRODUCTION_SITE : undefined,
  grepInvert: process.env.CI ? SKIP_IN_CI : SKIP_LOCALLY,
  workers: 2,
  // The commit under test; read by global-setup.mjs and global-teardown.mjs.
  // And the quarantined journeys safe-list-reporter.ts counts as skipped.
  metadata: {
    stagingSha: process.env.STAGING_SHA,
    quarantinedJourneys: quarantined,
  },
  reporter: process.env.CI
    ? [
        // Not `list`: that prints every failure's full message, which for a
        // signed-in journey can hold staff names (#3535). See the file.
        ["./safe-list-reporter.ts", LIST_OPTIONS],
        ["html", { open: "never", outputFolder: "playwright-report" }],
        // Names the journeys skipped for a missing secret; fails the run when
        // that secret is required (#4343).
        ["./skip-report.ts", REQUIRE_FLAGS],
      ]
    : [
        ["./safe-list-reporter.ts", LIST_OPTIONS],
        ["./skip-report.ts", REQUIRE_FLAGS],
      ],
  // A committed .only must fail the CI run, not skip the other tests.
  forbidOnly: Boolean(process.env.CI),
  use: {
    account: account(),
    adminAccount: adminAccount(),
    requireAccount: process.env.STAGING_REQUIRE_ACCOUNT === "1",
    requireAdminAccount: process.env.STAGING_REQUIRE_ADMIN_ACCOUNT === "1",
    stagingDomain,
    cloudflareAccess: cloudflareAccess(),
    printixRehearsal: printixRehearsal(),
    // The privacy prompt (#2703) has its own tests. These journeys start with
    // the choice already made for every staging site (the staging cookie of
    // packages/ui/src/lib/consent.ts), so the prompt never sits over a control
    // they use.
    storageState: {
      cookies: [
        {
          // The name the apps read on this host (consentScope): the staging
          // name under staging.barrels.gd, the plain one on a rehearsal domain.
          name:
            stagingDomain === "staging.barrels.gd" ||
            stagingDomain.endsWith(".staging.barrels.gd")
              ? "barrels_consent_staging"
              : "barrels_consent",
          value: `1.declined.${Date.now()}`,
          domain: localTarget ? stagingDomain : `.${stagingDomain}`,
          path: "/",
          expires: -1,
          httpOnly: false,
          secure: !localTarget,
          sameSite: "Lax",
        },
      ],
      origins: [],
    },
    // The browser never holds the token (access-headers.ts adds it in Node);
    // the suite still keeps no trace, as a trace records requests. Screenshots
    // hold pixels only, so they stay.
    trace: "off",
    screenshot: "only-on-failure",
  },
  projects: projects(),
});
