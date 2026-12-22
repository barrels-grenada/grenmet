import path from "node:path";
import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    // Cold jsdom workers are slow under a full parallel run; the 5 s default flakes.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Turbo runs two test tasks at once; half the cores each keeps them from starving each other.
    maxWorkers: "50%",
    environment: "node",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
  },
  resolve: {
    alias: {
      // Next's marker package throws outside a server bundle; tests are not one.
      "server-only": path.resolve(import.meta.dirname, "./src/test/empty.ts"),
    },
  },
});
