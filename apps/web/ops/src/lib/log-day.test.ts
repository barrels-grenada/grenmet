import { describe, expect, it } from "vitest";
import { dayWindow, grenadaToday, isDay } from "@/lib/log-day";

describe("dayWindow", () => {
  it("bounds a Grenada day (UTC-4) from inclusive to exclusive", () => {
    expect(dayWindow("2026-12-17")).toEqual({
      from: "2026-12-17T04:00:00.000Z",
      to: "2026-12-18T04:00:00.000Z",
    });
  });

  it("rejects text that is not a real date", () => {
    for (const bad of [
      "",
      "today",
      "2026-02-31",
      "2026-13-01",
      "17-12-2026",
      "2026-12-17T00:00",
      "9999-12-31",
      "0000-06-15",
    ]) {
      expect(dayWindow(bad)).toBeNull();
    }
  });
});

describe("isDay", () => {
  it("takes the last day the API can read, which has no log window", () => {
    expect(isDay("9999-12-31")).toBe(true);
    expect(isDay("0000-06-15")).toBe(false);
    expect(isDay("2026-02-31")).toBe(false);
  });
});

describe("grenadaToday", () => {
  it("is still yesterday for the first four hours of the UTC day", () => {
    expect(grenadaToday(new Date("2026-12-17T03:59:00Z"))).toBe("2026-12-16");
    expect(grenadaToday(new Date("2026-12-17T04:00:00Z"))).toBe("2026-12-17");
  });
});
