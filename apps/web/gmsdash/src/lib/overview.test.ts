import { describe, expect, it } from "vitest";
import { msToKnots, pickHomePoint, summariseRun } from "@/lib/overview";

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

  it("counts the next step's rain in full and skips a step at or before now", () => {
    const r = run(48);
    const rain: Record<number, number> = { 5: 9, 6: 2 };
    r.precipitation_mm = r.precipitation_mm.map((_, n) => rain[n] ?? 0);
    expect(summariseRun(r, T0 + 5 * HOUR + 600_000).rainMm).toBe(2);
    expect(summariseRun(r, T0 + 5 * HOUR).rainMm).toBe(2);
    expect(summariseRun(r, T0 + 4 * HOUR + 600_000).rainMm).toBe(11);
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
