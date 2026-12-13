import { describe, expect, it } from "vitest";
import { decodeParam, parseYearParam } from "./route-param";

describe("decodeParam", () => {
  it("decodes an encoded id and leaves a plain one alone", () => {
    expect(decodeParam("D%2D1")).toBe("D-1");
    expect(decodeParam("D1")).toBe("D1");
  });
  it("returns null for a malformed percent sequence", () => {
    expect(decodeParam("%E0%A4%A")).toBeNull();
    expect(decodeParam("100%")).toBeNull();
  });
});

describe("parseYearParam", () => {
  it("accepts a four-digit year in range", () => {
    expect(parseYearParam("2027")).toBe(2027);
  });
  it.each([undefined, "", "0", "0000", "abc", "1999", "2101", "20.5", " 202"])(
    "rejects %j before any call",
    (value) => {
      expect(parseYearParam(value)).toBeNull();
    }
  );
});
