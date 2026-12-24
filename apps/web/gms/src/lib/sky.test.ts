import { describe, expect, it } from "vitest";
import { moonPhase, sunTimes } from "./sky";

const ast = (date: Date) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Grenada",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
const minutes = (hhmm: string) => {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

describe("sunTimes for Grenada", () => {
  it("returns both times on the requested day at the end of the year", () => {
    const { sunrise, sunset } = sunTimes("2026-12-31");
    expect(sunrise.toISOString().slice(0, 10)).toBe("2026-12-31");
    expect(sunset.toISOString().slice(0, 10)).toBe("2026-12-31");
  });

  it("matches the GMS forecast sheet of 29 Sep 2026 within a few minutes", () => {
    const { sunrise, sunset } = sunTimes("2026-09-29");
    // Issued forecast: sunrise 05:58, sunset 17:56 AST.
    expect(
      Math.abs(minutes(ast(sunrise)) - minutes("05:58"))
    ).toBeLessThanOrEqual(5);
    expect(
      Math.abs(minutes(ast(sunset)) - minutes("17:56"))
    ).toBeLessThanOrEqual(5);
  });
  it("keeps days near twelve hours all year at 12°N", () => {
    for (const day of ["2026-06-21", "2026-12-21"]) {
      const { sunrise, sunset } = sunTimes(day);
      const hours = (sunset.getTime() - sunrise.getTime()) / 3_600_000;
      expect(hours).toBeGreaterThan(11.1);
      expect(hours).toBeLessThan(12.9);
    }
    const june = sunTimes("2026-06-21");
    const december = sunTimes("2026-12-21");
    expect(june.sunset.getTime() - june.sunrise.getTime()).toBeGreaterThan(
      december.sunset.getTime() - december.sunrise.getTime()
    );
  });
});

describe("moonPhase", () => {
  it("names known full and new moons", () => {
    // Partial lunar eclipse full moon; annular solar eclipse new moon.
    const full = moonPhase(new Date("2024-09-18T02:34:00Z"));
    expect(full.name).toBe("Full moon");
    expect(full.illumination).toBeGreaterThan(0.98);
    const fresh = moonPhase(new Date("2024-10-02T18:49:00Z"));
    expect(fresh.name).toBe("New moon");
    expect(fresh.illumination).toBeLessThan(0.02);
  });
  it.each([
    ["2024-09-24T18:50:00Z", "Last quarter"],
    ["2024-09-26T00:00:00Z", "Waning crescent"],
    ["2024-10-10T12:00:00Z", "First quarter"],
    ["2026-01-03T10:03:00Z", "Full moon"],
    ["2026-08-28T03:59:59Z", "Waxing gibbous"],
    ["2026-08-28T04:00:00Z", "Full moon"],
    ["2026-09-11T03:59:59Z", "New moon"],
    ["2026-09-11T04:00:00Z", "Waxing crescent"],
    ["2026-12-23T03:59:59Z", "Waxing gibbous"],
    ["2026-12-23T04:00:00Z", "Full moon"],
    ["2026-12-24T01:28:00Z", "Full moon"],
    ["2026-12-24T04:00:00Z", "Waning gibbous"],
    ["2026-12-30T12:00:00Z", "Last quarter"],
    ["2027-01-01T12:00:00Z", "Waning crescent"],
    ["2027-01-07T12:00:00Z", "New moon"],
  ])("names the Grenada day at %s", (instant, expected) => {
    expect(moonPhase(new Date(instant)).name).toBe(expected);
  });

  it("gives each principal phase one whole Grenada day in 2026 and 2027", () => {
    const cycle = [
      ["Full moon", "Waning gibbous"],
      ["Last quarter", "Waning crescent"],
      ["New moon", "Waxing crescent"],
      ["First quarter", "Waxing gibbous"],
    ] as const;
    let count = 0;
    let between = "Waxing gibbous";
    for (let day = 1; day <= 730; day++) {
      const start = new Date(Date.UTC(2026, 0, day, 4));
      const end = new Date(Date.UTC(2026, 0, day + 1, 4) - 1);
      const { name } = moonPhase(start);
      expect(moonPhase(end).name).toBe(name);
      if (name === between) continue;
      const next = cycle[count % cycle.length];
      expect(name).toBe(next?.[0]);
      between = next?.[1] ?? "";
      count++;
    }
    expect(count).toBe(99);
  });
});
