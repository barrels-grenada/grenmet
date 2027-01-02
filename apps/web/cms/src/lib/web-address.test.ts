import { describe, expect, it } from "vitest";
import { isWebAddress } from "./web-address";

describe("a link typed into the CMS", () => {
  it("is a full web address", () => {
    expect(isWebAddress("https://example.test/a?b=1")).toBe(true);
    for (const value of [
      "",
      "example.test",
      "javascript:alert(1)",
      "https://",
      "https://example.test/a b",
      "https://name:word@example.test/",
      "https://name@example.test/",
      `https://example.test/${"a".repeat(2000)}`,
    ])
      expect([value, isWebAddress(value)]).toEqual([value, false]);
  });
});
