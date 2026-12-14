import { defineConfig, devices } from "@playwright/test";

// The gate scanner's journey (#3073) runs against the real API, seeded by
// `scripts/verification/e2e-api.sh prepare` (src/ticketing/e2e_seed.py), which
// must allow this origin: BACKEND_CORS_ORIGINS=http://localhost:3064.
// E2E_WEB_SERVER=start serves the production build (`pnpm build` first, with
// VITE_API_URL set), as the "Browser journeys" workflow does; the default is
// the dev server.
const ORIGIN = "http://localhost:3064";
const API_URL = process.env.E2E_API_ORIGIN ?? "http://127.0.0.1:8000";
const production = process.env.E2E_WEB_SERVER === "start";

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  // One seeded ticket: the journey spends it, so never run in parallel.
  workers: 1,
  ...(process.env.CI && {
    reporter: [["list"], ["html", { open: "never" }]],
  }),
  // Flake policy (ADR-0081 step 7, docs/testing.md "Flaky tests"): CI retries
  // twice and keeps a trace of the first retry; a test that passes only after a
  // retry fails the run (failOnFlakyTests) and gets an issue.
  retries: process.env.CI ? 2 : 0,
  failOnFlakyTests: Boolean(process.env.CI),
  // Only the full tag form skips a test (check-browser-tests.mjs enforces it).
  grepInvert: process.env.CI
    ? /(?<=^|\s)@quarantine-issue-\d+-until-\d{4}-\d{2}-\d{2}(?=\s|$)/u
    : undefined,
  // A committed .only must fail the CI run, not skip the other tests.
  forbidOnly: Boolean(process.env.CI),
  use: {
    baseURL: ORIGIN,
    trace: process.env.CI ? "on-first-retry" : "off",
  },
  webServer: {
    command: production ? "pnpm preview" : "pnpm dev",
    url: ORIGIN,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: { VITE_API_URL: API_URL },
  },
  projects: [{ name: "phone", use: { ...devices["Pixel 7"] } }],
});
