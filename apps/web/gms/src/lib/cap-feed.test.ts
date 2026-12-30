// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { proxyCapFeed } from "@/lib/cap-feed";

vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("proxyCapFeed", () => {
  it("passes the upstream feed through with its content type", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("<rss/>", {
            status: 200,
            headers: {
              age: "4",
              "cache-control":
                "public, max-age=7, must-revalidate, stale-if-error=0",
              "content-type": "application/rss+xml",
            },
          })
      )
    );
    const response = await proxyCapFeed("/api/cap/rss.xml", "text/xml");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/rss+xml");
    expect(await response.text()).toBe("<rss/>");
    // The API knows when the first warning in the feed ends.
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=7, must-revalidate, stale-if-error=0"
    );
    expect(response.headers.get("age")).toBe("4");
  });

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
    const answer = proxyCapFeed("/api/cap/rss.xml", "text/xml");
    // The clock set back an hour must not make it longer.
    vi.setSystemTime(Date.now() - 3_600_000);
    await vi.advanceTimersByTimeAsync(takes);
    const response = await answer;
    expect(await response.text()).toBe("<rss/>");
    expect(response.headers.get("cache-control")).toBe(kept);
  });

  it("keeps nothing when the API does not say how long", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<rss/>", { status: 200 }))
    );
    const response = await proxyCapFeed("/api/cap/rss.xml", "text/xml");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("never caches an upstream error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("boom", {
            status: 500,
            headers: { "cache-control": "public, max-age=8" },
          })
      )
    );
    const response = await proxyCapFeed("/api/cap/rss.xml", "text/xml");
    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("returns 503, never an empty feed, when the API is unreachable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("down")))
    );
    const response = await proxyCapFeed("/api/cap/rss.xml", "text/xml");
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
