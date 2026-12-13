import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { accountPool } from "../../kit";

// The account app's first journey: single sign-on from the auth app, then the
// profile shows the account's name. It runs on the journey stack (the API seeded
// by scripts/verification/e2e-api.sh prepare), with the auth app on :3000 and the
// account app on :3018. It lives beside tests/staging, so it uses the root's
// Playwright dependency. Run from the repository root:
//   pnpm exec playwright test -c tests/journeys/account/playwright.config.ts
const AUTH_ORIGIN = "http://localhost:3000";
const ACCOUNT_ORIGIN = "http://localhost:3018";
const production = process.env.E2E_WEB_SERVER === "start";

export default defineConfig({
  testDir: join(process.cwd(), "tests/journeys/account"),
  // One seeded account per worker (tests/kit): never more workers than accounts.
  workers: accountPool(process.env).length,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  ...(process.env.CI && {
    reporter: [["list"], ["html", { open: "never" }]],
  }),
  // Flake policy (ADR-0081 step 7, docs/testing.md "Flaky tests").
  retries: process.env.CI ? 2 : 0,
  failOnFlakyTests: Boolean(process.env.CI),
  // Only the full tag form skips a test (check-browser-tests.mjs enforces it).
  grepInvert: process.env.CI
    ? /(?<=^|\s)@quarantine-issue-\d+-until-\d{4}-\d{2}-\d{2}(?=\s|$)/u
    : undefined,
  forbidOnly: Boolean(process.env.CI),
  use: {
    baseURL: ACCOUNT_ORIGIN,
    trace: process.env.CI ? "on-first-retry" : "off",
  },
  webServer: [
    {
      command: production ? "pnpm start" : "pnpm dev",
      cwd: join(process.cwd(), "apps/web/auth"),
      url: AUTH_ORIGIN,
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
    },
    {
      command: production ? "pnpm start" : "pnpm dev",
      cwd: join(process.cwd(), "apps/web/account"),
      url: ACCOUNT_ORIGIN,
      // The production build refuses a local or http own-origin (#3312). The
      // value only shapes the "Add a passkey" return link, which no journey
      // follows, so a reserved https name (RFC 2606) passes the check without
      // loosening it. Set on this server only: the auth and bookings apps also
      // read ACCOUNT_APP_URL and must keep sending visitors to the local one.
      env: production
        ? { ACCOUNT_APP_URL: "https://account.example.test" }
        : {},
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
    },
  ],
  projects: [
    // Signs each worker's account in through the API once (tests/kit).
    { name: "setup", testMatch: /.*\.setup\.ts/u },
    {
      name: "signed-in",
      use: { ...devices["Desktop Chrome"] },
      dependencies: ["setup"],
      testMatch: /.*\.signed-in\.spec\.ts/u,
    },
  ],
});
