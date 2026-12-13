import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSentryAfterResponse } from "@/lib/flush-sentry";
import { isCloudflareWorker } from "@/lib/runtime";

const { flush, waitUntil } = vi.hoisted(() => ({
  flush: vi.fn(() => Promise.resolve(true)),
  waitUntil: vi.fn(),
}));
vi.mock("@sentry/nextjs", () => ({ flush }));
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: () => ({ ctx: { waitUntil } }),
}));

describe("isCloudflareWorker", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("is false on Node.js", () => {
    expect(isCloudflareWorker()).toBe(false);
  });

  it("is true when workerd reports its user agent", () => {
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
    expect(isCloudflareWorker()).toBe(true);
  });

  it("is true on the explicit flag even when navigator is gone", () => {
    vi.stubGlobal("navigator", undefined);
    vi.stubEnv("BARRELS_RUNTIME", "workers");
    expect(isCloudflareWorker()).toBe(true);
  });

  it("is false for any other flag value", () => {
    vi.stubEnv("BARRELS_RUNTIME", "node");
    expect(isCloudflareWorker()).toBe(false);
  });
});

describe("flushSentryAfterResponse", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("does nothing outside Workers", () => {
    flushSentryAfterResponse();
    expect(flush).not.toHaveBeenCalled();
    expect(waitUntil).not.toHaveBeenCalled();
  });

  it("keeps the Worker alive until Sentry has sent its events", async () => {
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
    flushSentryAfterResponse();
    await vi.waitFor(() => expect(waitUntil).toHaveBeenCalledTimes(1));
    expect(flush).toHaveBeenCalledWith(2000);
  });
});
