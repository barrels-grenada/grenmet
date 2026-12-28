// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { proxyFeed } from "@/lib/feed-proxy";

vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("proxyFeed", () => {
  it.each([
    ["3 s", 2100, "public, max-age=4, must-revalidate, stale-if-error=0"],
    ["all of it", 6100, "no-store"],
  ])("takes the time of a slow body off: %s", async (_, takes, kept) => {
    vi.stubGlobal("fetch", () => {
      const body = new ReadableStream({
        start(stream) {
          setTimeout(() => {
            stream.enqueue(new TextEncoder().encode("<rss/>"));
            stream.close();
          }, takes);
        },
      });
      return Promise.resolve(
        new Response(body, {
          headers: {
            "cache-control":
              "public, max-age=7, must-revalidate, stale-if-error=0",
          },
        })
      );
    });
    const answer = proxyFeed("/api/cap/rss.xml", "text/xml");
    // The clock set back an hour must not make it longer.
    vi.setSystemTime(Date.now() - 3_600_000);
    await vi.advanceTimersByTimeAsync(takes);
    const response = await answer;
    expect(await response.text()).toBe("<rss/>");
    expect(response.headers.get("cache-control")).toBe(kept);
  });
});
