// @vitest-environment node
//
// Node, not jsdom: walks the app directory to prove the IA migration left no
// old route behind and that every redirect lands on a real page.
import {
  getRedirectUrl,
  unstable_getResponseFromNextConfig,
} from "next/experimental/testing/server";
import { describe, expect, it, vi } from "vitest";
import { env } from "@/lib/env";
import { movedPath, ROUTE_MOVES, routeMoveRedirects } from "@/lib/route-moves";
import { APP_DIR, routesOnDisk, serves } from "@/test/routes";
import nextConfig from "../../next.config";

// Next's config tester expects the global its own server sets up first.
await vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  Object.assign(globalThis, { AsyncLocalStorage });
});

const routes = [...routesOnDisk(APP_DIR), "/"];
// `/alerts/[identifier]` matches any one-segment address, but next.config
// redirects run before routing, so a retired `/alerts/<word>` move wins over it.
const isServed = (href: string) =>
  routes.some(
    (route) => route !== "/alerts/[identifier]" && serves(route, href)
  );

describe("ROUTE_MOVES", () => {
  it.each(ROUTE_MOVES.map(([from]) => from))(
    "%s is no longer served by a page",
    (from) => {
      expect(isServed(from)).toBe(false);
    }
  );

  it.each(ROUTE_MOVES)("%s redirects to a real page at %s", (_from, to) => {
    expect(isServed(to)).toBe(true);
  });

  it("sends every old URL straight to its final page, never via another move", () => {
    for (const [, to] of ROUTE_MOVES) {
      expect(movedPath(to)).toBe(to);
    }
  });

  it("lists more specific prefixes before the prefixes that contain them", () => {
    for (const [i, [from]] of ROUTE_MOVES.entries()) {
      const shadowedBy = ROUTE_MOVES.slice(0, i).find(([earlier]) =>
        from.startsWith(`${earlier}/`)
      );
      expect(shadowedBy).toBeUndefined();
    }
  });
});

describe("movedPath", () => {
  it.each([
    ["/forecasts/2026/09/28", "/weather/2026/09/28"],
    ["/forecasts", "/weather"],
    ["/products/issued/abc", "/weather/issued/abc"],
    ["/bulletins/flood", "/alerts/bulletins/flood"],
    ["/resources/hurricane", "/alerts/prepare/hurricane"],
    ["/warnings", "/alerts"],
    ["/warnings/levels", "/alerts/levels"],
    ["/warnings/cyclone/archive", "/explore/history/hurricanes"],
    ["/alerts/cyclone/archive", "/explore/history/hurricanes"],
    ["/alerts/marine", "/alerts/bulletins/marine"],
    ["/alerts/advisories", "/alerts"],
    ["/alerts/get-alerts/status", "/alerts/get-alerts"],
    ["/climate/archive", "/weather/archive"],
    ["/about/services", "/services"],
    ["/services/media", "/about/media"],
    ["/media", "/about/media"],
    ["/resources/hurricane-names", "/explore/hurricane-names"],
    ["/sectors/aviation", "/services/aviation"],
    ["/aviation/metar-taf", "/services/aviation/metar-taf"],
    ["/events/spicemas", "/services/tourism/events/spicemas"],
    ["/news/2026/storm", "/explore/news/2026/storm"],
    ["/newsletter", "/newsletter"],
    ["/alerts", "/alerts"],
    ["/warnings-archive", "/warnings-archive"],
  ])("%s → %s", (from, to) => {
    expect(movedPath(from)).toBe(to);
  });
});

function responseFor(path: string) {
  return unstable_getResponseFromNextConfig({
    nextConfig,
    url: new URL(path, env.NEXT_PUBLIC_SITE_URL).href,
  });
}

describe("routeMoveRedirects", () => {
  it.each(["confirmed", "unsubscribed", "expired", "invalid"])(
    "keeps result=%s on the way from the email link to the sign-up page",
    async (result) => {
      const path = "/subscribe/status";
      const query = `?result=${result}`;
      const response = await responseFor(`${path}${query}`);
      const target = movedPath(path);
      expect(isServed(target)).toBe(true);
      expect(target).toBe("/alerts/get-alerts");
      expect(getRedirectUrl(response)).toBe(
        new URL(`${target}${query}`, env.NEXT_PUBLIC_SITE_URL).href
      );
    }
  );

  it("keeps the result out of search while the sign-up page stays public", async () => {
    const page = await responseFor("/alerts/get-alerts");
    expect(page.headers.has("X-Robots-Tag")).toBe(false);
    const result = await responseFor("/alerts/get-alerts?result=confirmed");
    expect(result.headers.get("X-Robots-Tag")).toContain("noindex");
  });

  it("redirects the bare prefix and everything under it, permanently", () => {
    expect(routeMoveRedirects()).toContainEqual({
      source: "/sectors/:path*",
      destination: "/services/:path*",
      permanent: true,
    });
    expect(routeMoveRedirects()).toContainEqual({
      source: "/almanac",
      destination: "/weather/sun-and-sky",
      permanent: true,
    });
  });
});
