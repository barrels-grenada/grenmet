import { beforeEach, expect, it, vi } from "vitest";

const monitoring = vi.hoisted(() => ({
  captureRouterTransitionStart: vi.fn(),
  init: vi.fn(),
  load: vi.fn(),
}));

vi.mock("@sentry/nextjs", () => {
  monitoring.load();
  return {
    captureRouterTransitionStart: monitoring.captureRouterTransitionStart,
    init: monitoring.init,
  };
});

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.stubGlobal("__BARRELS_PUBLIC_ENV__", {
    NEXT_PUBLIC_SENTRY_DSN: "https://public@example.test/1",
  });
  return () => vi.unstubAllGlobals();
});

async function start() {
  const { onRouterTransitionStart } = await import(
    "../../instrumentation-client"
  );
  await vi.dynamicImportSettled();
  expect(monitoring.load).toHaveBeenCalledTimes(1);
  return onRouterTransitionStart;
}

it("admin start-up survives a failed monitoring import", async () => {
  monitoring.load.mockImplementation(() => {
    throw new Error("Monitoring unavailable");
  });
  const onRouterTransitionStart = await start();
  await expect(onRouterTransitionStart("/", "push")).resolves.toBeUndefined();
  expect(monitoring.init).not.toHaveBeenCalled();
});

it("a page change survives a monitoring handler that throws after a good start", async () => {
  monitoring.captureRouterTransitionStart.mockImplementation(() => {
    throw new Error("Monitoring broke");
  });
  const onRouterTransitionStart = await start();
  expect(monitoring.init).toHaveBeenCalledOnce();
  await expect(onRouterTransitionStart("/", "push")).resolves.toBeUndefined();
  expect(monitoring.captureRouterTransitionStart).toHaveBeenCalledWith(
    "/",
    "push"
  );
});
