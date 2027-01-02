import { describe, expect, it } from "vitest";
import { contrastWithWhite, safeAccent } from "./colour";
import { emailPalette } from "./palette";

/**
 * The same table as `tests/test_email_colour.py` (issue #1622): both languages must
 * print the same accent for every row.
 */
const ACCENT_CASES: [string | null | undefined, string][] = [
  ["#0b63ee", "#0b63ee"],
  ["#0B63EE", "#0b63ee"],
  ["#2563eb", "#2563eb"],
  ["#0b132b", "#0b132b"],
  // 4.54:1 against white: passes. 4.48:1: falls back to Barrels blue.
  ["#767676", "#767676"],
  ["#777777", emailPalette.accentDefault],
  ["#ff0000", emailPalette.accentDefault],
  ["#ffff00", emailPalette.accentDefault],
  ["#ffc0cb", emailPalette.accentDefault],
  ["#fff", emailPalette.accentDefault],
  ["#0b63ee00", emailPalette.accentDefault],
  [" #0b63ee", emailPalette.accentDefault],
  ["red", emailPalette.accentDefault],
  ["url(javascript:1)", emailPalette.accentDefault],
  ["", emailPalette.accentDefault],
  [null, emailPalette.accentDefault],
  [undefined, emailPalette.accentDefault],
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
