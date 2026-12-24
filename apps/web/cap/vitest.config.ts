import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Cold jsdom workers are slow under a full parallel run; the 5 s default flakes.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Turbo runs two test tasks at once; half the cores each keeps them from starving each other.
    maxWorkers: "50%",
    environment: "jsdom",
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "json-summary", "html"],
      // Default scope (files the suite loads). Floors only rise; mirrored in
      // scripts/guardrails/coverage-baseline.json.
      thresholds: { lines: 87.4, branches: 75 },
    },
    // jsdom looks like a browser to the typed env module, which then refuses
    // server variables; supply the values the code under test reads instead.
    env: {
      SKIP_ENV_VALIDATION: "true",
      CAP_API_URL: "http://localhost:8000",
      AUTH_API_URL: "http://localhost:8000",
      AUTH_API_V1_STR: "/api/v1",
      AUTH_APP_URL: "http://localhost:3000",
      CAP_SESSION_COOKIE_NAME: "cap_desk_session",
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
