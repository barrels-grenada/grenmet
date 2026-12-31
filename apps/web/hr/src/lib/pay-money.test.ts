import { describe, expect, it } from "vitest";
import {
  parseMinor,
  percentToFraction,
  percentWords,
  plainNumber,
} from "./pay-money";

describe("an amount as typed", () => {
  it.each([
    ["1234.5", 123_450],
    ["EC$1,234.50", 123_450],
    ["XCD 40", 4000],
    ["$0.05", 5],
    ["0", 0],
  ])("%s", (typed, minor) => {
    expect(parseMinor(typed)).toBe(minor);
  });

  it.each(["", "-5", "12,50", "1.234", "ten", "1,23,456"])(
    "refuses %j",
    (typed) => {
      expect(parseMinor(typed)).toBeNull();
    }
  );
});

describe("a percentage as typed", () => {
  it.each([
    ["6.25", "0.0625"],
    ["10 %", "0.1000"],
    ["100", "1.0000"],
    ["0", "0.0000"],
  ])("%s", (typed, fraction) => {
    expect(percentToFraction(typed)).toBe(fraction);
  });

  it.each(["", "100.01", "-1", "1.234"])("refuses %j", (typed) => {
    expect(percentToFraction(typed)).toBeNull();
  });

  it("reads back without zeros at the end", () => {
    expect(percentWords("0.0625")).toBe("6.25%");
    expect(percentWords("0.1000")).toBe("10%");
    expect(percentWords("1.0000")).toBe("100%");
    expect(percentWords("0.0000")).toBe("0%");
  });
});

it("reads a number without zeros at the end", () => {
  expect(plainNumber("4.00")).toBe("4");
  expect(plainNumber("173.330")).toBe("173.33");
  expect(plainNumber(null)).toBe("?");
});
