import { describe, expect, it } from "vitest";
import {
  astClock,
  dualClock,
  dueIn,
  upcomingDeadlines,
  zuluClock,
} from "./next-issues";

const at = (iso: string) => new Date(iso);

describe("clocks", () => {
  it("formats Zulu and Grenada time (UTC-4)", () => {
    expect(zuluClock(at("2026-12-19T10:22:00Z"))).toBe("10:22Z");
    expect(astClock(at("2026-12-19T10:22:00Z"))).toBe("06:22 AST");
    expect(astClock(at("2026-12-19T02:00:00Z"))).toBe("22:00 AST");
    expect(dualClock(at("2026-12-19T10:22:00Z"))).toBe("10:22Z · 06:22 AST");
  });

  it("counts minutes and hours to a deadline", () => {
    const now = at("2026-12-19T10:00:00Z");
    expect(dueIn(at("2026-12-19T10:18:00Z"), now)).toBe("Due in 18 min");
    expect(dueIn(at("2026-12-19T12:00:00Z"), now)).toBe("In 2 h");
    expect(dueIn(at("2026-12-19T12:05:00Z"), now)).toBe("In 2 h 5 min");
  });
});

describe("upcomingDeadlines", () => {
  const now = at("2026-12-19T10:22:00Z");

  it("lists the next five in time order and tints only what is due within the hour", () => {
    const list = upcomingDeadlines(now);
    expect(list.map((d) => `${d.clock} ${d.title}`)).toEqual([
      "11:00Z METAR TGPY",
      "07:00 AST Morning Forecast",
      "16:00Z TAF TGPY 1918/2018",
      "12:00 AST Midday Forecast",
      "22:00Z TAF TGPY 2000/2100",
    ]);
    expect(list.filter((d) => d.dueSoon).map((d) => d.title)).toEqual([
      "METAR TGPY",
      "Morning Forecast",
    ]);
  });

  it("marks the hourly METAR due and the TAF routine", () => {
    const list = upcomingDeadlines(now, 10);
    const metar = list.find((d) => d.title === "METAR TGPY");
    expect(metar?.dueSoon).toBe(true);
    expect(metar?.state).toBe("Due in 38 min");
    const taf = list.find((d) => d.title.startsWith("TAF"));
    expect(taf?.dueSoon).toBe(false);
    expect(taf?.state).toBe("Routine");
  });

  it("never lists a deadline that has passed", () => {
    for (const d of upcomingDeadlines(now, 20)) {
      expect(d.at.getTime()).toBeGreaterThanOrEqual(now.getTime());
    }
  });
});
