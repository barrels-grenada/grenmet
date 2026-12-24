import { describe, expect, it } from "vitest";
import { labelAreaCode } from "@/lib/label";
import { clockText, dayTimeText, sinceText, timeText } from "@/lib/times";

const NOON = new Date("2026-12-10T16:00:00Z");
const text = (value: string) => value.replaceAll("\u00a0", " ");

describe("times a cleaner reads", () => {
  it.each([
    ["00:05", "12:05 am"],
    ["06:00", "6:00 am"],
    ["12:00", "12:00 pm"],
    ["22:30", "10:30 pm"],
  ])("writes %s as %s", (given, expected) => {
    expect(text(clockText(given))).toBe(expected);
  });

  it("uses Grenada's clock and day, also just after midnight UTC", () => {
    expect(text(timeText("2026-12-10T13:46:00Z"))).toBe("9:46 am");
    // 01:30 UTC on the 11th is still the evening of the 10th in Grenada.
    expect(text(dayTimeText("2026-12-11T01:30:00Z", NOON))).toBe(
      "today 9:30 pm"
    );
  });

  it("says the day when it was not today", () => {
    expect(text(sinceText("2026-12-10T13:46:00Z", NOON))).toBe("Since 9:46 am");
    expect(text(sinceText("2026-12-09T13:46:00Z", NOON))).toBe(
      "Since yesterday 9:46 am"
    );
    expect(text(sinceText("2026-12-07T13:46:00Z", NOON))).toBe(
      "Since 7 December 9:46 am"
    );
  });
});

describe("the area code in a label", () => {
  it("reads a signed label and nothing else", () => {
    expect(labelAreaCode("v1.GND-A0010.abc_-1")).toBe("GND-A0010");
    expect(labelAreaCode("label-1")).toBeNull();
    expect(labelAreaCode("v1..abc")).toBeNull();
  });
});
