// @vitest-environment node
import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";
import {
  IMAGERY_CACHE_CONTROL,
  WARNING_PAGE_CACHE_CONTROL,
} from "./storm-cache";

// Each of these switches the outage copy off at Cloudflare.
const NEVER_STALE = /s-maxage|must-revalidate|proxy-revalidate|no-cache/u;

describe("storm cache headers", () => {
  it("keeps imagery for a minute and lets Cloudflare serve it in an outage", () => {
    const parts = IMAGERY_CACHE_CONTROL.split(", ");
    expect(parts).toContain("public");
    // Owner decision 15 Nov 2026: about a minute, never longer.
    expect(parts).toContain("max-age=60");
    expect(parts).toContain("stale-if-error=86400");
    expect(IMAGERY_CACHE_CONTROL).not.toMatch(NEVER_STALE);
  });

  it("keeps no copy of a warning page or a draft preview", async () => {
    const rules = (await nextConfig.headers?.()) ?? [];
    const alerts = rules.find((rule) => rule.source === "/alerts/:path*");
    expect(alerts?.headers).toEqual([
      { key: "Cache-Control", value: WARNING_PAGE_CACHE_CONTROL },
    ]);
    expect(WARNING_PAGE_CACHE_CONTROL).toContain("no-store");
    const preview = rules.find((rule) => rule.source === "/preview");
    expect(preview?.headers).toContainEqual({
      key: "Cache-Control",
      value: "no-store",
    });
  });
});
