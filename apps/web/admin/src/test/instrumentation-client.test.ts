import { afterEach, expect, it, vi } from "vitest";

const loadMonitoring = vi.hoisted(() => vi.fn());

vi.mock("@sentry/nextjs", () => {
  loadMonitoring();
  throw new Error("Monitoring unavailable");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("admin start-up survives a failed monitoring import", async () => {
  vi.stubGlobal("__BARRELS_PUBLIC_ENV__", {
    NEXT_PUBLIC_SENTRY_DSN: "https://public@example.test/1",
  });
  const { onRouterTransitionStart } = await import(
    "../../instrumentation-client"
  );
  await vi.dynamicImportSettled();
  expect(loadMonitoring).toHaveBeenCalledTimes(1);
  await expect(onRouterTransitionStart("/", "push")).resolves.toBeUndefined();
});
