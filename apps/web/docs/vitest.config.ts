import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Cold workers are slow under a full parallel run; the 5 s default flakes.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    maxWorkers: "50%",
    environment: "node",
    globals: true,
    include: ["src/**/*.test.{ts,tsx}"],
  },
  resolve: {
    alias: {
      "content-collections": path.resolve(
        import.meta.dirname,
        "./.content-collections/generated/index.js"
      ),
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
});
