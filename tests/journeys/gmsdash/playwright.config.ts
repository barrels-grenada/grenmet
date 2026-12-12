import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { accountPool } from "../../kit";

// Browser journeys for the GMS Dashboard: single sign-on from the auth app, then the
// app's own pages. They run on the journey stack (the API seeded by
// scripts/verification/e2e-api.sh prepare), with the auth app on :3000 and the
// app on :3013. They live beside tests/staging, so they use the root's
// Playwright dependency. Run from the repository root:
//   pnpm exec playwright test -c tests/journeys/gmsdash/playwright.config.ts
const AUTH_ORIGIN = "http://localhost:3000";
const APP_ORIGIN = "http://localhost:3013";
const production = process.env.E2E_WEB_SERVER === "start";

export default defineConfig({
  testDir: join(process.cwd(), "tests/journeys/gmsdash"),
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
    baseURL: APP_ORIGIN,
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
      cwd: join(process.cwd(), "apps/web/gmsdash"),
      url: APP_ORIGIN,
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
    // A visitor with no session: needs neither the setup nor an account.
    {
      name: "signed-out",
      use: { ...devices["Desktop Chrome"] },
      testMatch: /.*\.signed-out\.spec\.ts/u,
    },
  ],
});
