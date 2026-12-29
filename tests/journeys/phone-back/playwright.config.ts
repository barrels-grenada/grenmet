import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

// Back and closing screens in the phone apps after a real return from sign-in.
// The API and the sign-in site are answered by the test, so it needs no stack.
// It lives here so that it uses the root's Playwright dependency. Run from the
// repository root:
//   pnpm exec playwright test -c tests/journeys/phone-back/playwright.config.ts
// PHONE_BACK_WEBKIT=1 also runs it in WebKit (Safari), where that is installed.
const ORIGIN = "http://localhost:3043";

export default defineConfig({
  testDir: join(process.cwd(), "tests/journeys/phone-back"),
  timeout: 120_000,
  expect: { timeout: 15_000 },
  workers: 1,
  // Flake policy (ADR-0081 step 7, docs/testing.md "Flaky tests").
  retries: process.env.CI ? 2 : 0,
  failOnFlakyTests: Boolean(process.env.CI),
  forbidOnly: Boolean(process.env.CI),
  use: { baseURL: ORIGIN, trace: "off" },
  webServer: {
    command: "pnpm dev",
    url: ORIGIN,
    cwd: join(process.cwd(), "apps/pwa/shopkeeper"),
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    env: {
      NEXT_PUBLIC_API_URL: "http://localhost:3099",
      NEXT_PUBLIC_AUTH_URL: "http://localhost:3098",
    },
  },
  projects: [
    { name: "phone", use: { ...devices["Pixel 7"] } },
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    ...(process.env.PHONE_BACK_WEBKIT
      ? [
          { name: "iphone", use: { ...devices["iPhone 15"] } },
          { name: "safari", use: { ...devices["Desktop Safari"] } },
        ]
      : []),
  ],
});
