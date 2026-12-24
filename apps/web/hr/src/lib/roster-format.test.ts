import { describe, expect, it } from "vitest";
import {
  addDays,
  cappedWindow,
  dayHeading,
  eachDate,
  grenadaHour,
  MAX_WINDOW_DAYS,
  pickPeriod,
  shiftTimes,
  todayInGrenada,
} from "./roster-format";

describe("addDays and eachDate", () => {
  it("adds across month and year ends", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
  });

  it("lists every date in a window, inclusive", () => {
    expect(eachDate("2026-12-30", "2027-01-01")).toEqual([
      "2026-12-30",
      "2026-12-31",
      "2027-01-01",
    ]);
  });
});

describe("cappedWindow", () => {
  it("keeps a short period whole", () => {
    expect(cappedWindow("2026-12-01", "2026-12-14")).toEqual({
      start: "2026-12-01",
      end: "2026-12-14",
      capped: false,
    });
  });

  it("stops at the API's 92-day limit and says so", () => {
    const window = cappedWindow("2026-01-01", "2026-12-31");
    expect(window.capped).toBe(true);
    expect(eachDate(window.start, window.end)).toHaveLength(MAX_WINDOW_DAYS);
  });
});

describe("dayHeading", () => {
  it("gives a short weekday and day", () => {
    expect(dayHeading("2026-12-14")).toEqual({ weekday: "Mon", day: "14 Dec" });
  });
});

describe("shiftTimes", () => {
  it("reads the local clock times", () => {
    expect(
      shiftTimes({
        all_day: false,
        starts_at_local: "2026-12-01T07:00:00",
        ends_at_local: "2026-12-01T15:30:00",
      })
    ).toBe("07:00 to 15:30");
  });

  it("says all day when there are no printed hours", () => {
    expect(
      shiftTimes({ all_day: true, starts_at_local: null, ends_at_local: null })
    ).toBe("All day");
  });
});

describe("pickPeriod", () => {
  const periods = [
    { id: "c", period_start: "2027-01-01", period_end: "2027-01-14" },
    { id: "b", period_start: "2026-12-15", period_end: "2026-12-31" },
    { id: "a", period_start: "2026-12-01", period_end: "2026-12-14" },
  ];

  it("honours a requested id that is in the list", () => {
    expect(pickPeriod(periods, "a", "2026-12-20")?.id).toBe("a");
  });

  it("ignores a requested id that is not in the list", () => {
    expect(pickPeriod(periods, "zzz", "2026-12-20")?.id).toBe("b");
  });

  it("defaults to the period holding today, else the newest", () => {
    expect(pickPeriod(periods, undefined, "2026-12-05")?.id).toBe("a");
    expect(pickPeriod(periods, undefined, "2026-06-01")?.id).toBe("c");
  });

  it("returns undefined for no periods", () => {
    expect(pickPeriod([], undefined, "2026-12-05")).toBeUndefined();
  });
});

describe("todayInGrenada", () => {
  it("is still the previous day at 02:00 UTC", () => {
    expect(todayInGrenada(new Date("2026-12-06T02:00:00Z"))).toBe("2026-12-05");
  });

  it("matches UTC by midday", () => {
    expect(todayInGrenada(new Date("2026-12-05T16:00:00Z"))).toBe("2026-12-05");
  });
});

describe("grenadaHour", () => {
  it("counts from midnight in Grenada", () => {
    expect(grenadaHour(new Date("2026-12-24T04:10:00Z"))).toBe(0);
    expect(grenadaHour(new Date("2026-12-24T03:59:00Z"))).toBe(23);
  });
});
