import { afterEach, describe, expect, it, vi } from "vitest";
import {
  visitorAddressFromForwardedFor,
  visitorAddressFromHeaders,
} from "./visitor-forward";

describe("visitorAddressFromForwardedFor", () => {
  it("takes the entry the trusted proxies appended, not a forged leading one", () => {
    expect(visitorAddressFromForwardedFor("203.0.113.9, 198.51.100.7", 1)).toBe(
      "198.51.100.7"
    );
    expect(
      visitorAddressFromForwardedFor("10.0.0.1, 198.51.100.7, 172.16.0.2", 2)
    ).toBe("198.51.100.7");
  });

  it("returns null for a missing or malformed entry", () => {
    expect(visitorAddressFromForwardedFor(null, 1)).toBeNull();
    expect(visitorAddressFromForwardedFor("not-an-ip", 1)).toBeNull();
  });
});

describe("visitorAddressFromHeaders", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const headers = (entries: Record<string, string>) => new Headers(entries);

  it("uses cf-connecting-ip on Cloudflare Workers", () => {
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
    const incoming = headers({
      "cf-connecting-ip": "198.51.100.9",
      "x-forwarded-for": "6.6.6.6, 203.0.113.7",
    });
    expect(visitorAddressFromHeaders(incoming, 1)).toBe("198.51.100.9");
  });

  it("falls back to x-forwarded-for on Workers when cf-connecting-ip is not an address", () => {
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
    const incoming = headers({
      "cf-connecting-ip": "nonsense",
      "x-forwarded-for": "203.0.113.7",
    });
    expect(visitorAddressFromHeaders(incoming, 1)).toBe("203.0.113.7");
  });

  it("never reads cf-connecting-ip on Node.js, where a visitor could forge it", () => {
    const incoming = headers({
      "cf-connecting-ip": "198.51.100.9",
      "x-forwarded-for": "203.0.113.7",
    });
    expect(visitorAddressFromHeaders(incoming, 1)).toBe("203.0.113.7");
  });
});
