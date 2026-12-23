import { describe, expect, it } from "vitest";
import type { TideEvent } from "./almanac";
import { swellArrow } from "./swell-arrow";
import { tideCurve, tidesAhead } from "./tide-curve";

const turn = (
  type: "HIGH" | "LOW",
  time: string,
  height: number
): TideEvent => ({
  event_type: type,
  height_m_mllw: height,
  time_local: `${time}-04:00`,
  time_utc: `${time}Z`,
  timing_quality: "predicted",
});
const EVENTS = [
  turn("HIGH", "2026-12-23T12:00:00", 0.6),
  turn("LOW", "2026-12-23T18:00:00", 0),
  turn("HIGH", "2026-12-24T00:00:00", 0.4),
];
const at = (time: string) => new Date(`${time}Z`);

describe("tideCurve", () => {
  it("falls to the next low and puts now half way down at half time", () => {
    const curve = tideCurve(EVENTS, at("2026-12-23T15:00:00"));
    expect(curve?.isRising).toBe(false);
    expect(curve?.next.time_utc).toBe("2026-12-23T18:00:00Z");
    expect(curve?.now.x).toBeCloseTo(25);
    expect(curve?.now.y).toBeCloseTo(50);
    expect(curve?.turns.map((item) => [item.x, Math.round(item.y)])).toEqual([
      [50, 100],
      [100, 33],
    ]);
  });

  it("draws nothing without a turn on both sides of now", () => {
    expect(tideCurve(EVENTS, at("2026-12-23T11:00:00"))).toBeNull();
    expect(tideCurve(EVENTS, at("2026-12-24T01:00:00"))).toBeNull();
    expect(tideCurve([], at("2026-12-23T15:00:00"))).toBeNull();
  });

  it("lists only turns still to come", () => {
    expect(tidesAhead(EVENTS, at("2026-12-23T18:00:00"))).toHaveLength(1);
  });
});

describe("swellArrow", () => {
  it("points where the waves go", () => {
    // The drawn arrow points north-east (45 degrees).
    expect(swellArrow("SW")).toEqual({ rotate: "0deg" });
    expect(swellArrow("E")).toEqual({ rotate: "225deg" });
    expect(swellArrow("N to E")).toBeUndefined();
  });
});
