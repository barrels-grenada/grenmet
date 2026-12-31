import { describe, expect, it } from "vitest";
import {
  msToKnots,
  pickHomePoint,
  rainBetween,
  summariseRun,
} from "@/lib/overview";

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 19, 12);

type Run = Parameters<typeof summariseRun>[0];

function run(count: number): Run {
  const idx = Array.from({ length: count }, (_, i) => i);
  return {
    cloud_cover_pct: idx.map(() => 10),
    mslp_hpa: idx.map(() => 1014),
    precipitation_mm: idx.map(() => 0.5),
    temperature_c: idx.map(() => 28.4),
    valid_times: idx.map((i) => new Date(T0 + i * HOUR).toISOString()),
    wind_direction_deg: idx.map(() => 80),
    wind_gust_ms: idx.map((i) => 8 + i * 0.1),
    wind_speed_ms: idx.map(() => 7),
  };
}

describe("msToKnots", () => {
  it("converts and rounds", () => {
    expect(msToKnots(7)).toBe(14);
    expect(msToKnots(0)).toBe(0);
  });
});

describe("pickHomePoint", () => {
  it("prefers the airport, else the first point", () => {
    expect(pickHomePoint([{ key: "x" }, { key: "mbia" }])).toEqual({
      key: "mbia",
    });
    expect(pickHomePoint([{ key: "x" }])).toEqual({ key: "x" });
    expect(pickHomePoint([])).toBeUndefined();
  });
});

describe("summariseRun", () => {
  it("reads the step in force but windows from now to now + 12 h", () => {
    const now = T0 + 5 * HOUR + 600_000;
    const s = summariseRun(run(48), now);
    expect(s.start?.time).toBe(T0 + 5 * HOUR);
    expect(s.start?.windKt).toBe(14);
    expect(s.start?.directionDeg).toBe(80);
    expect(s.hours[0]?.time).toBe(T0 + 6 * HOUR);
    expect(s.hours.at(-1)?.time).toBe(T0 + 17 * HOUR);
    expect(
      s.hours.every((h) => h.time >= now && h.time <= now + 12 * HOUR)
    ).toBe(true);
  });

  it("prorates hourly rain across now", () => {
    const r = run(48);
    const rain: Record<number, number> = { 5: 9, 6: 2 };
    r.precipitation_mm = r.precipitation_mm.map((_, n) => rain[n] ?? 0);
    expect(summariseRun(r, T0 + 5 * HOUR).rainMm).toBe(2);
    expect(summariseRun(r, T0 + 5 * HOUR + 1_800_000).rainMm).toBe(1);
    expect(summariseRun(r, T0 + 4 * HOUR + 600_000).rainMm).toBe(9.5);
  });

  it("finds the strongest gust and totals rain without the first step", () => {
    const s = summariseRun(run(48), T0);
    expect(s.peak).toEqual({ kt: 18, time: T0 + 11 * HOUR });
    expect(s.rainMm).toBe(6);
  });

  it("never reports a gust below the mean wind", () => {
    const r = run(3);
    r.wind_gust_ms = [3, 3, 3];
    expect(summariseRun(r, T0).hours[0]?.gustKt).toBe(14);
  });

  it("starts at the first future step when the run begins later", () => {
    const s = summariseRun(run(4), T0 - 2 * HOUR);
    expect(s.hours[0]?.time).toBe(T0);
  });

  it("is empty when every step is in the past", () => {
    const s = summariseRun(run(3), T0 + 100 * HOUR);
    expect(s.hours).toEqual([]);
    expect(s.start).toBeNull();
    expect(s.peak).toBeNull();
  });

  it("keeps nulls as null, not zero", () => {
    const r = run(3);
    r.wind_speed_ms = [null, null, null];
    r.wind_gust_ms = [null, null, null];
    r.precipitation_mm = [null, null, null];
    const s = summariseRun(r, T0);
    expect(s.start?.windKt).toBeNull();
    expect(s.peak).toBeNull();
    expect(s.rainMm).toBeNull();
  });
});

describe("rainBetween with coarse steps", () => {
  const at = (hours: number[]) => hours.map((h) => T0 + h * HOUR);

  it("3-hourly: prorates the step at the start and the one at the end", () => {
    // Steps end at 0, 3, 6, 9, 12, 15 h with 6 mm each (first has no start).
    const times = at([0, 3, 6, 9, 12, 15]);
    const values = [6, 6, 6, 6, 6, 6];
    // (1 h, 13 h]: 2/3 of (0,3], full 6 and 9, full 12, 1/3 of (12,15].
    expect(rainBetween(times, values, T0 + HOUR, T0 + 13 * HOUR)).toBe(
      4 + 6 + 6 + 6 + 2
    );
  });

  it("6-hourly: a 12 h window can cover 2 steps plus 2 slivers", () => {
    const times = at([0, 6, 12, 18, 24]);
    const values = [0, 6, 6, 6, 6];
    // (3 h, 15 h]: half of (0,6], all of (6,12], half of (12,18].
    expect(rainBetween(times, values, T0 + 3 * HOUR, T0 + 15 * HOUR)).toBe(
      3 + 6 + 3
    );
  });

  it("counts a first step after `from` in full", () => {
    expect(rainBetween(at([1, 4]), [6, 6], T0, T0 + 12 * HOUR)).toBe(12);
  });

  it("ignores NaN times and NaN values instead of printing NaN", () => {
    expect(
      rainBetween([Number.NaN, T0 + 3 * HOUR], [5, 5], T0, T0 + 12 * HOUR)
    ).toBeNull();
    expect(rainBetween(at([1, 4]), [Number.NaN, 2], T0, T0 + 12 * HOUR)).toBe(
      2
    );
  });

  it("is null when no step has a value in range", () => {
    expect(
      rainBetween(at([0, 3]), [null, null], T0, T0 + 12 * HOUR)
    ).toBeNull();
  });
});

describe("msToKnots at rounding edges", () => {
  it.each([
    // [m/s, knots]: 1 m/s is 1.943844 kt.
    [0.25, 0],
    [0.26, 1],
    [17.2, 33],
    [17.3, 34],
    [24.4, 47],
    [24.5, 48],
    [32.6, 63],
    [33, 64],
  ])("%f m/s reads %i kt", (ms, knots) => {
    expect(msToKnots(ms)).toBe(knots);
  });
});

describe("summariseRun with zero, missing and old values", () => {
  it("keeps a measured zero as zero", () => {
    const r = run(3);
    r.wind_speed_ms = [0, 0, 0];
    r.wind_gust_ms = [0, 0, 0];
    r.wind_direction_deg = [0, 0, 0];
    r.temperature_c = [0, 0, 0];
    r.precipitation_mm = [0, 0, 0];
    const s = summariseRun(r, T0);
    expect(s.start).toEqual({
      directionDeg: 0,
      gustKt: 0,
      temperatureC: 0,
      time: T0,
      windKt: 0,
    });
    expect(s.peak).toEqual({ kt: 0, time: T0 });
    expect(s.rainMm).toBe(0);
  });

  it("does not invent a gust from the wind, or a wind from the gust", () => {
    const r = run(2);
    r.wind_gust_ms = [null, 8];
    r.wind_speed_ms = [7, null];
    const s = summariseRun(r, T0);
    expect(s.hours.map((h) => [h.windKt, h.gustKt])).toEqual([
      [14, null],
      [null, 16],
    ]);
  });

  it("does not borrow a later value for a step that has none", () => {
    const r = run(3);
    r.temperature_c = [null, 30, 30];
    r.wind_direction_deg = [null, 90, 90];
    const s = summariseRun(r, T0);
    expect(s.start?.temperatureC).toBeNull();
    expect(s.start?.directionDeg).toBeNull();
  });

  it("keeps a step in force for 6 hours and not a moment longer", () => {
    // One step, then nothing until 12 h later.
    const r = run(2);
    r.valid_times = [T0, T0 + 12 * HOUR].map((t) => new Date(t).toISOString());
    expect(summariseRun(r, T0 + 6 * HOUR).start?.time).toBe(T0);
    expect(summariseRun(r, T0 + 6 * HOUR + 1).start?.time).toBe(T0 + 12 * HOUR);
  });

  it("gives Grenada hours across midnight and new year", () => {
    const r = run(3);
    r.valid_times = [
      "2027-01-01T03:00:00Z",
      "2027-01-01T04:00:00Z",
      "2027-01-01T05:00:00Z",
    ];
    const s = summariseRun(r, Date.parse("2027-01-01T03:00:00Z"));
    expect(s.hours.map((h) => h.hour)).toEqual(["23", "00", "01"]);
  });
});
