import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Cold jsdom workers are slow under a full parallel run; the 5 s default flakes.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    maxWorkers: "50%",
    environment: "jsdom",
    // jsdom looks like a browser to the typed env module, which then refuses
    // server variables; supply the values the code under test reads instead.
    env: {
      SKIP_ENV_VALIDATION: "true",
      AUTH_APP_URL: "http://localhost:3000",
      AUTH_API_URL: "http://localhost:8000",
      AUTH_API_V1_STR: "/api/v1",
      OPS_SESSION_COOKIE_NAME: "ops_session",
      OPS_SSO_CLIENT_SECRET: "ops-test-client-secret-01-not-a-real-key",
    },
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
  },
  resolve: {
    alias: [
      { find: "@", replacement: path.resolve(import.meta.dirname, "./src") },
      // Next's marker package throws outside a server bundle; tests are not one.
      {
        find: "server-only",
        replacement: path.resolve(import.meta.dirname, "./src/test/empty.ts"),
      },
      // Static image imports: see packages/gms/src/test/image-stub.ts.
      {
        find: /^.*\.(png|jpe?g|gif|svg|webp|avif)$/u,
        replacement: path.resolve(
          import.meta.dirname,
          "../../../packages/gms/src/test/image-stub.ts"
        ),
      },
    ],
  },
});
