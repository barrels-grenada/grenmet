import { describe, expect, it } from "vitest";
import {
  DEFAULT_DAYS,
  eventLabel,
  parseDays,
  rangeFor,
} from "./org-analytics-range";

describe("parseDays", () => {
  it("accepts the offered ranges only", () => {
    expect(parseDays("7")).toBe(7);
    expect(parseDays("90")).toBe(90);
    expect(parseDays(["7", "90"])).toBe(7);
  });

  it("falls back to the default for anything else", () => {
    for (const value of [undefined, "", "abc", "5", "-1", "9999", "30; drop"]) {
      expect(parseDays(value)).toBe(DEFAULT_DAYS);
    }
  });
});

describe("rangeFor", () => {
  it("covers the last N days up to today, inclusive, in UTC", () => {
    const now = new Date("2026-12-15T23:30:00Z");
    expect(rangeFor(7, now)).toEqual({
      end: "2026-12-15",
      start: "2026-12-09",
    });
    expect(rangeFor(30, now)).toEqual({
      end: "2026-12-15",
      start: "2026-11-16",
    });
  });
});

describe("eventLabel", () => {
  it("uses plain words, and shows an unknown name readably", () => {
    expect(eventLabel("booking_confirmed")).toBe("Bookings confirmed");
    expect(eventLabel("some_new_event")).toBe("some new event");
  });
});
