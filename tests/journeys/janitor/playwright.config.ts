import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

// The cleaner's Today journey. Since ADR-0086 the app signs in at the auth app, so
// the journey also serves the auth app on :3000 (the app's NEXT_PUBLIC_AUTH_URL).
// It lives beside tests/staging rather than in the
// app, so it uses the root's Playwright dependency (the app's package.json has no
// @playwright/test). It runs against the journey stack: the API seeded by
// scripts/verification/e2e-api.sh prepare, with the mail catcher the sign-in code
// is read from. The app is the dev server on :3061 unless E2E_WEB_SERVER=start
// serves the production build. Run from the repository root:
//   pnpm exec playwright test -c tests/journeys/janitor/playwright.config.ts
const ORIGIN = "http://localhost:3061";
const AUTH_ORIGIN = "http://localhost:3000";
const API_URL = process.env.E2E_API_ORIGIN ?? "http://127.0.0.1:8000";
const production = process.env.E2E_WEB_SERVER === "start";

export default defineConfig({
  testDir: join(process.cwd(), "tests/journeys/janitor"),
  timeout: 180_000,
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
  webServer: [
    {
      command: production ? "pnpm preview" : "pnpm dev",
      url: ORIGIN,
      cwd: join(process.cwd(), "apps/pwa/janitor"),
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: { NEXT_PUBLIC_API_URL: API_URL, NEXT_PUBLIC_AUTH_URL: AUTH_ORIGIN },
    },
    {
      command: production ? "pnpm start" : "pnpm dev",
      url: AUTH_ORIGIN,
      cwd: join(process.cwd(), "apps/web/auth"),
      // Never reuse a running auth server: its API address is its own, and the
      // journey guard probes the API this config pins.
      reuseExistingServer: false,
      timeout: 180_000,
      env: { AUTH_API_URL: API_URL },
    },
  ],
  projects: [{ name: "phone", use: { ...devices["Pixel 7"] } }],
});
