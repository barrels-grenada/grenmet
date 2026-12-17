import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

// Journey for the Operations Center (#1887). It lives beside the account journey
// so it uses the root's Playwright dependency (apps/web/ops declares none).
// Run from the repository root:
//   pnpm exec playwright test -c tests/journeys/ops/playwright.config.ts
// Start the app first (pnpm dev:web:ops) or let Playwright start it; a running
// server on :3044 is reused.
// E2E_WEB_SERVER=start serves the production build (`next build` first), which
// is what the "Browser journeys" workflow does for the other apps; the default
// stays `pnpm dev`. The journey needs the journeys stack's API and the data of
// apps/api/fastapi/scripts/seed_e2e_ops.py (scripts/verification/e2e-api.sh prepare).
const production = process.env.E2E_WEB_SERVER === "start";

export default defineConfig({
  testDir: join(process.cwd(), "tests/journeys/ops"),
  ...(process.env.CI && {
    reporter: [["list"], ["html", { open: "never" }]],
  }),
  // The first request to a cold Next dev server compiles the page.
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
  // The journey writes to one shared organisation, so one worker runs it.
  workers: 1,
  use: {
    baseURL: "http://localhost:3044",
    trace: process.env.CI ? "on-first-retry" : "off",
  },
  webServer: {
    command: production ? "pnpm start" : "pnpm dev",
    cwd: join(process.cwd(), "apps/web/ops"),
    url: "http://localhost:3044/api/health",
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
