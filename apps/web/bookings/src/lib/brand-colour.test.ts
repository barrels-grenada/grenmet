import { describe, expect, it } from "vitest";
import {
  checkBrandColour,
  contrastWithWhite,
  DEFAULT_ACCENT,
  pageAccent,
  safeAccent,
} from "./brand-colour";

/**
 * The same table as `packages/email-templates/src/components/colour.test.ts` and
 * `tests/test_email_colour.py` (issue #1622): every language prints the same
 * accent for each row.
 */
const ACCENT_CASES: [string | null | undefined, string][] = [
  ["#0b63ee", "#0b63ee"],
  ["#0B63EE", "#0b63ee"],
  ["#2563eb", "#2563eb"],
  ["#0b132b", "#0b132b"],
  // 4.54:1 against white: passes. 4.48:1: falls back to Barrels blue.
  ["#767676", "#767676"],
  ["#777777", DEFAULT_ACCENT],
  ["#ff0000", DEFAULT_ACCENT],
  ["#ffff00", DEFAULT_ACCENT],
  ["#ffc0cb", DEFAULT_ACCENT],
  ["#fff", DEFAULT_ACCENT],
  ["#0b63ee00", DEFAULT_ACCENT],
  [" #0b63ee", DEFAULT_ACCENT],
  ["red", DEFAULT_ACCENT],
  ["url(javascript:1)", DEFAULT_ACCENT],
  ["", DEFAULT_ACCENT],
  [null, DEFAULT_ACCENT],
  [undefined, DEFAULT_ACCENT],
];

describe("safeAccent", () => {
  it.each(ACCENT_CASES)("prints %j as %j", (stored, printed) => {
    expect(safeAccent(stored)).toBe(printed);
  });

  it("keeps the contrast rule at the boundary", () => {
    expect(contrastWithWhite("#767676")).toBeGreaterThanOrEqual(4.5);
    expect(contrastWithWhite("#777777")).toBeLessThan(4.5);
    expect(contrastWithWhite("#000000")).toBeCloseTo(21, 5);
  });
});

describe("checkBrandColour", () => {
  it("says nothing is set for an empty field", () => {
    expect(checkBrandColour("")).toEqual({ kind: "empty" });
  });

  it.each(["0b63ee", "#0b63e", "#0b63eeff", "#gggggg", " #0b63ee", "red"])(
    "flags %j as invalid, not as a colour",
    (text) => {
      expect(checkBrandColour(text)).toEqual({ kind: "invalid" });
    }
  );

  it("passes a colour that clears 4.5:1 and reports its ratio", () => {
    const check = checkBrandColour("#0B63EE");
    expect(check).toEqual({
      kind: "pass",
      hex: "#0b63ee",
      ratio: expect.any(Number),
    });
    if (check.kind !== "pass") {
      throw new Error("expected a pass");
    }
    expect(check.ratio).toBeGreaterThanOrEqual(4.5);
  });

  it("falls back for a pale colour, and never rounds a failing ratio up to 4.5", () => {
    expect(checkBrandColour("#777777")).toEqual({
      kind: "fallback",
      hex: "#777777",
      ratio: 4.4,
    });
    expect(checkBrandColour("#ffff00")).toMatchObject({ kind: "fallback" });
  });

  it("agrees with safeAccent for every row of the table", () => {
    for (const [stored] of ACCENT_CASES) {
      if (typeof stored !== "string") {
        continue;
      }
      const check = checkBrandColour(stored);
      const printed = safeAccent(stored);
      if (check.kind === "pass") {
        expect(printed).toBe(check.hex);
      } else {
        expect(printed).toBe(DEFAULT_ACCENT);
      }
    }
  });
});

describe("pageAccent", () => {
  it("returns the lower-case hex that passes, and null for anything else", () => {
    expect(pageAccent("#0B63EE")).toBe("#0b63ee");
    expect(pageAccent("#767676")).toBe("#767676");
    expect(pageAccent("#777777")).toBeNull();
    expect(pageAccent("#ffff00")).toBeNull();
    expect(pageAccent("red")).toBeNull();
    expect(pageAccent("red;background:url(x)")).toBeNull();
    expect(pageAccent("#0b63ee;")).toBeNull();
    expect(pageAccent(" #0b63ee")).toBeNull();
    expect(pageAccent("")).toBeNull();
    expect(pageAccent(null)).toBeNull();
    expect(pageAccent(undefined)).toBeNull();
  });

  it("agrees with safeAccent: the email fallback is Barrels blue wherever the page has no accent", () => {
    for (const value of ["#0b63ee", "#777777", "red", null]) {
      expect(safeAccent(value)).toBe(pageAccent(value) ?? DEFAULT_ACCENT);
    }
  });
});
