// @vitest-environment node
import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

describe("events next.config headers()", () => {
  it("sends the four baseline security headers on every route (#3366)", async () => {
    const rules = await nextConfig.headers?.();
    expect(rules).toBeDefined();
    const all = (rules ?? []).filter((r) => r.source === "/:path*");
    expect(all).toHaveLength(1);
    const map = new Map((all[0]?.headers ?? []).map((h) => [h.key, h.value]));
    expect(map.get("Strict-Transport-Security")).toBe(
      "max-age=31536000; includeSubDomains"
    );
    expect(map.get("X-Content-Type-Options")).toBe("nosniff");
    expect(map.get("X-Frame-Options")).toBe("SAMEORIGIN");
    expect(map.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
  });
});
