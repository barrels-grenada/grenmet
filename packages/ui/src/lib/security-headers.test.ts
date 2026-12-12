import { describe, expect, it } from "vitest";
import { baselineSecurityHeaders } from "./security-headers";

describe("baselineSecurityHeaders", () => {
  it("matches Traefik's secure-headers middleware exactly", () => {
    expect(baselineSecurityHeaders()).toEqual([
      {
        key: "Strict-Transport-Security",
        value: "max-age=31536000; includeSubDomains",
      },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Frame-Options", value: "SAMEORIGIN" },
      {
        key: "Referrer-Policy",
        value: "strict-origin-when-cross-origin",
      },
    ]);
  });

  it("returns a fresh array each call", () => {
    expect(baselineSecurityHeaders()).not.toBe(baselineSecurityHeaders());
  });
});
