import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

// One cleaning day: GMS Admin (:3101), the Janitor phone app (:3061) and the auth
// app (:3100) against the journeys API. Start it with
//   tests/journeys/janitor-day/walk.sh
// which makes its own database, API, mail catcher and object store. The two web
// apps have ports of their own, so another journey on this machine is not in the way.
const API_URL = process.env.E2E_API_ORIGIN ?? "http://127.0.0.1:8000";
const AUTH_ORIGIN = "http://localhost:3100";

export default defineConfig({
  testDir: join(process.cwd(), "tests/journeys/janitor-day"),
  timeout: 900_000,
  expect: { timeout: 45_000 },
  // One day in one building: the tests share it, in this order.
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  use: {
    ...devices["Desktop Chrome"],
    actionTimeout: 45_000,
    navigationTimeout: 120_000,
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: "pnpm dev",
      url: "http://localhost:3061",
      cwd: join(process.cwd(), "apps/pwa/janitor"),
      reuseExistingServer: false,
      timeout: 180_000,
      env: { NEXT_PUBLIC_API_URL: API_URL, NEXT_PUBLIC_AUTH_URL: AUTH_ORIGIN },
    },
    {
      command: "pnpm exec next dev --turbopack --port 3100",
      url: AUTH_ORIGIN,
      cwd: join(process.cwd(), "apps/web/auth"),
      reuseExistingServer: false,
      timeout: 180_000,
      env: { AUTH_API_URL: API_URL, AUTH_APP_URL: AUTH_ORIGIN },
    },
    {
      command:
        "node scripts/copy-maplibre-worker.mjs && pnpm exec next dev --turbopack --port 3101",
      url: "http://localhost:3101/api/health",
      cwd: join(process.cwd(), "apps/web/gaa-admin"),
      reuseExistingServer: false,
      timeout: 180_000,
      env: {
        AUTH_API_URL: API_URL,
        AUTH_APP_URL: AUTH_ORIGIN,
        JANITOR_APP_URL: "http://localhost:3061",
        // Its settings need a value; the same placeholder as in e2e.yml.
        RESEND_API_KEY: "build-only-placeholder",
      },
    },
  ],
});
