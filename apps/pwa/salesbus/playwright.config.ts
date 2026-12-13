import { defineConfig, devices } from "@playwright/test";

// The driver's day on a phone, with the API answered by the test (page.route), so
// it needs no backend. The dev server is started with a local API address (plain
// http is allowed on this machine only; src/env.ts). A running server on :3030 is
// reused unless CI.
const API = "http://localhost:3099";

export default defineConfig({
  testDir: "./e2e",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  // Flake policy (ADR-0081 step 7, docs/testing.md "Flaky tests"): CI retries
  // twice and keeps a trace of the first retry; a test that passes only after a
  // retry fails the run (failOnFlakyTests) and gets an issue. Quarantined tests are skipped in CI.
  retries: process.env.CI ? 2 : 0,
  // A run where a test passed only after a retry fails: the retry keeps the
  // trace, it must not hide an intermittent real failure.
  failOnFlakyTests: Boolean(process.env.CI),
  // Only the full tag form skips a test (check-browser-tests.mjs enforces it).
  grepInvert: process.env.CI
    ? /(?<=^|\s)@quarantine-issue-\d+-until-\d{4}-\d{2}-\d{2}(?=\s|$)/u
    : undefined,
  // A committed .only must fail the CI run, not skip the other tests.
  forbidOnly: Boolean(process.env.CI),
  use: {
    baseURL: "http://localhost:3030",
    trace: process.env.CI ? "on-first-retry" : "off",
  },
  webServer: {
    command: "pnpm dev",
    url: "http://localhost:3030",
    env: {
      NEXT_PUBLIC_API_URL: API,
      NEXT_PUBLIC_AUTH_URL: "http://localhost:3098",
    },
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
  projects: [{ name: "phone", use: { ...devices["Pixel 7"] } }],
});
