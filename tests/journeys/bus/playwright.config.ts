import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

// The staff bus from the office to the rider: GMS Admin (:3001), the Bus phone
// app (:3062) and the auth app (:3000) against the journeys API. Start it with
//   tests/journeys/bus/walk.sh
// which makes its own database, API and mail catcher and builds the phone app: the
// part without signal needs the build's service worker (apps/pwa/bus/public/sw.js).
const API_URL = process.env.E2E_API_ORIGIN ?? "http://127.0.0.1:8000";
const AUTH_PORT = process.env.E2E_AUTH_PORT ?? "3000";
const OFFICE_PORT = process.env.E2E_OFFICE_PORT ?? "3001";
const AUTH_ORIGIN = `http://localhost:${AUTH_PORT}`;
export const OFFICE_ORIGIN = `http://localhost:${OFFICE_PORT}`;

export default defineConfig({
  testDir: join(process.cwd(), "tests/journeys/bus"),
  timeout: 600_000,
  expect: { timeout: 30_000 },
  // One day of one bus: the tests share it.
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  use: {
    ...devices["Desktop Chrome"],
    actionTimeout: 30_000,
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: "python3 -m http.server 3062 --bind 127.0.0.1 --directory out",
      url: "http://127.0.0.1:3062",
      cwd: join(process.cwd(), "apps/pwa/bus"),
      reuseExistingServer: false,
    },
    {
      command: `pnpm dev --port ${AUTH_PORT}`,
      url: AUTH_ORIGIN,
      cwd: join(process.cwd(), "apps/web/auth"),
      reuseExistingServer: false,
      timeout: 180_000,
      env: { AUTH_API_URL: API_URL, AUTH_APP_URL: AUTH_ORIGIN },
    },
    {
      command: `pnpm dev --port ${OFFICE_PORT}`,
      url: `${OFFICE_ORIGIN}/api/health`,
      cwd: join(process.cwd(), "apps/web/gaa-admin"),
      reuseExistingServer: false,
      timeout: 180_000,
      env: {
        AUTH_API_URL: API_URL,
        AUTH_APP_URL: AUTH_ORIGIN,
        // Its settings need a value; the same placeholder as in e2e.yml.
        RESEND_API_KEY: "build-only-placeholder",
      },
    },
  ],
});
