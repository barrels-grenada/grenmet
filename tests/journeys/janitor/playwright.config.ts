import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

// The cleaner's Today journey. It lives beside tests/staging rather than in the
// app, so it uses the root's Playwright dependency (the app's package.json has no
// @playwright/test). It runs against the journey stack: the API seeded by
// scripts/verification/e2e-api.sh prepare, with the mail catcher the sign-in code
// is read from. The app is the dev server on :3061 unless E2E_WEB_SERVER=start
// serves the production build. Run from the repository root:
//   pnpm exec playwright test -c tests/journeys/janitor/playwright.config.ts
const ORIGIN = "http://localhost:3061";
const API_URL = process.env.E2E_API_ORIGIN ?? "http://127.0.0.1:8000";
const production = process.env.E2E_WEB_SERVER === "start";

export default defineConfig({
  testDir: join(process.cwd(), "tests/journeys/janitor"),
  timeout: 60_000,
  expect: { timeout: 15_000 },
  workers: 1,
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
    baseURL: ORIGIN,
    trace: process.env.CI ? "on-first-retry" : "off",
  },
  webServer: {
    command: production ? "pnpm preview" : "pnpm dev",
    url: ORIGIN,
    cwd: join(process.cwd(), "apps/pwa/janitor"),
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: { NEXT_PUBLIC_API_URL: API_URL },
  },
  projects: [{ name: "phone", use: { ...devices["Pixel 7"] } }],
});
