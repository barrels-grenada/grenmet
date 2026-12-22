import { describe, expect, it } from "vitest";
import {
  visitorAddress,
  visitorAddressFromForwardedFor,
  visitorHeaders,
} from "../src/visitor";

const secret = "visitor-test-secret-0000000000001";
const from = (entries: Record<string, string>) => new Headers(entries);
const chain = from({ "x-forwarded-for": "6.6.6.6, 203.0.113.7, 172.70.0.1" });

describe("visitorAddressFromForwardedFor", () => {
  it("counts from the right and ignores forged leading entries", () => {
    expect(visitorAddressFromForwardedFor("6.6.6.6, 198.51.100.7", 1)).toBe(
      "198.51.100.7"
    );
    expect(
      visitorAddressFromForwardedFor("10.0.0.1, 198.51.100.7, 172.16.0.2", 2)
    ).toBe("198.51.100.7");
  });

  it("never selects the left-most entry when hops is below 1", () => {
    expect(visitorAddressFromForwardedFor("6.6.6.6, 198.51.100.7", 0)).toBe(
      "198.51.100.7"
    );
    expect(visitorAddressFromForwardedFor("6.6.6.6, 198.51.100.7", -3)).toBe(
      "198.51.100.7"
    );
  });

  it("returns null when absent, malformed or out of range", () => {
    expect(visitorAddressFromForwardedFor(null, 1)).toBeNull();
    expect(visitorAddressFromForwardedFor("not-an-ip", 1)).toBeNull();
    expect(visitorAddressFromForwardedFor("203.0.113.7", 2)).toBeNull();
  });
});

describe("visitorAddress", () => {
  it("uses cf-connecting-ip only when running on a Worker", () => {
    const headers = from({
      "cf-connecting-ip": "198.51.100.9",
      "x-forwarded-for": "6.6.6.6, 203.0.113.7",
    });
    expect(visitorAddress(headers, 1, true)).toBe("198.51.100.9");
    expect(visitorAddress(headers, 1, false)).toBe("203.0.113.7");
  });

  it("reads nothing else on a Worker without one valid cf-connecting-ip", () => {
    for (const connecting of [
      undefined,
      "nonsense",
      "198.51.100.9, 192.0.2.1",
    ]) {
      const headers = from({
        ...(connecting ? { "cf-connecting-ip": connecting } : {}),
        "x-forwarded-for": "203.0.113.7",
      });
      expect(visitorAddress(headers, 1, true)).toBeNull();
    }
  });

  it("never reads x-real-ip", () => {
    expect(visitorAddress(from({ "x-real-ip": "198.51.100.9" }), 1, true)).toBe(
      null
    );
  });

  it("takes the entry behind the trusted proxies", () => {
    expect(visitorAddress(chain, 1, false)).toBe("172.70.0.1");
    expect(visitorAddress(chain, 2, false)).toBe("203.0.113.7");
  });
});

describe("visitorHeaders", () => {
  it("sends the address with the secret", () => {
    expect(visitorHeaders(chain, secret, 2, false)).toEqual({
      "X-Visitor-IP": "203.0.113.7",
      "X-Visitor-Secret": secret,
    });
  });

  it("sends nothing without a secret or an address", () => {
    expect(visitorHeaders(chain, undefined, 2, false)).toEqual({});
    expect(visitorHeaders(from({}), secret, 1, false)).toEqual({});
  });
});
