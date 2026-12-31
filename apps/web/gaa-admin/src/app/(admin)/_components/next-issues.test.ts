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
      "22:00Z TAF TGPY 2000/2024",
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

describe("upcomingDeadlines across day boundaries", () => {
  const titles = (now: string, count = 12) =>
    upcomingDeadlines(new Date(now), count).map((d) => `${d.clock} ${d.title}`);

  it("lists each product once across the Zulu midnight", () => {
    // 01:00Z on the 20th is 21:00 AST on the 19th.
    const list = titles("2026-12-20T01:00:00Z", 6);
    expect(list.filter((x) => x.includes("Marine"))).toEqual([
      "05:00 AST Marine Forecast",
    ]);
    expect(list).toContain("04:00Z TAF TGPY 2006/2106");
  });

  it("issues the 00Z-validity TAF at 22Z and moves on to the 04Z issue after it", () => {
    const list = titles("2026-12-19T17:00:00Z", 3);
    expect(list).toContain("22:00Z TAF TGPY 2000/2024");
    const after = titles("2026-12-19T22:30:00Z", 12);
    expect(after).not.toContain("22:00Z TAF TGPY 2000/2024");
    expect(after).toContain("04:00Z TAF TGPY 2006/2106");
  });

  it("numbers TAF validity across a month end", () => {
    const list = titles("2026-12-31T20:00:00Z");
    expect(list).toContain("22:00Z TAF TGPY 0100/0124");
    expect(list).toContain("04:00Z TAF TGPY 0106/0206");
  });

  it("ends a month at hour 24 of its last day", () => {
    expect(titles("2027-01-30T20:00:00Z")).toContain(
      "22:00Z TAF TGPY 3100/3124"
    );
  });

  it("leaves away a TAF that is out, and only that one", () => {
    const now = new Date("2026-12-19T21:00:00Z");
    const list = upcomingDeadlines(
      now,
      12,
      "undecided",
      null,
      (validFrom) => validFrom.getTime() === Date.parse("2026-12-20T00:00:00Z")
    ).map((d) => d.title);
    expect(list).not.toContain("TAF TGPY 2000/2024");
    expect(list).toContain("TAF TGPY 2006/2106");
  });

  it("lists the next day's first METAR at midnight Zulu", () => {
    expect(titles("2026-12-19T23:30:00Z", 1)).toEqual(["00:00Z METAR TGPY"]);
  });
});
