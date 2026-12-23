import { describe, expect, it } from "vitest";
import {
  at,
  DARIO,
  DAY,
  lateRun,
  run,
  stop,
  underWayRun,
} from "@/components/bus/run-fixtures";
import {
  boardAge,
  clock,
  dayLabel,
  driversOnBoard,
  driverText,
  grenadaDay,
  lastMarkedStop,
  lateBadge,
  lateness,
  leaves,
  minutesText,
  parseDay,
  quietMinutes,
  sectionRuns,
  stopMark,
  takesDriver,
} from "./runs";

const ids = (runs: { tripId: number }[]) => runs.map((item) => item.tripId);

describe("the Grenada day and clock", () => {
  it("stays on the Grenada day until midnight there", () => {
    expect(grenadaDay("2027-01-13T03:59:59Z")).toBe("2027-01-12");
    expect(grenadaDay("2027-01-13T04:00:00Z")).toBe("2027-01-13");
  });

  it("reads midnight and noon the way people say them", () => {
    expect(clock(at("00:05"))).toBe("12:05\u00a0am");
    expect(clock(at("12:00"))).toBe("12:00\u00a0pm");
    expect(clock(at("23:50"))).toBe("11:50\u00a0pm");
  });

  it("names the date of a run that does not leave on the board's day", () => {
    const night = run({
      departsAt: at("23:50", "2027-01-11"),
      serviceDate: "2027-01-11",
    });
    expect(leaves(night, DAY)).toBe("11:50\u00a0pm, Monday 11 January");
    expect(leaves(run(), DAY)).toBe("4:10\u00a0am");
  });

  it("takes only a real calendar day from the address", () => {
    expect(parseDay("2027-01-12")).toBe("2027-01-12");
    for (const wrong of ["2027-02-30", "12/01/2027", "", undefined, ["x"]]) {
      expect(parseDay(wrong)).toBeNull();
    }
    expect(dayLabel("2027-01-12")).toBe("Tuesday 12 January");
  });
});

describe("the order of the board", () => {
  it("groups by standing, each by departure and the last ended first", () => {
    const secondLate = lateRun({ departsAt: at("04:12") });
    const firstLate = lateRun({ departsAt: at("04:00") });
    const missed = run({ departsAt: at("03:20"), standing: "missed" });
    const moving = underWayRun();
    const planned = run({ departsAt: at("06:00") });
    const endedEarly = run({
      departsAt: at("02:55"),
      endedAt: at("03:40"),
      standing: "ended",
      status: "ended",
    });
    const endedLast = run({
      departsAt: at("02:50"),
      endedAt: at("03:58"),
      standing: "ended",
      status: "ended",
    });
    const sections = sectionRuns([
      endedEarly,
      planned,
      secondLate,
      moving,
      endedLast,
      missed,
      firstLate,
    ]);
    expect(ids(sections.call)).toEqual(ids([firstLate, secondLate]));
    expect(ids(sections.missed)).toEqual(ids([missed]));
    expect(ids(sections.underWay)).toEqual(ids([moving]));
    expect(ids(sections.later)).toEqual(ids([planned]));
    expect(ids(sections.ended)).toEqual(ids([endedLast, endedEarly]));
  });

  it("puts an open run of last night before today's runs", () => {
    const today = underWayRun({ departsAt: at("00:10") });
    const lastNight = underWayRun({
      departsAt: at("23:50", "2027-01-11"),
      serviceDate: "2027-01-11",
    });
    expect(ids(sectionRuns([today, lastNight]).underWay)).toEqual(
      ids([lastNight, today])
    );
  });
});

describe("the last stop and how late it was", () => {
  it("takes the furthest marked stop and tells a stop driven past", () => {
    const moving = underWayRun();
    expect(lastMarkedStop(moving)?.stopName).toBe("Upper Field");
    expect(moving.stops.map((item) => stopMark(moving, item))).toEqual([
      "marked",
      "not_marked",
      "marked",
      "to_come",
    ]);
  });

  it("expects nothing more of an ended run", () => {
    const ended = underWayRun({ standing: "ended", status: "ended" });
    expect(ended.stops.map((item) => stopMark(ended, item))).toEqual([
      "marked",
      "not_marked",
      "marked",
      "not_marked",
    ]);
  });

  it("compares with the planned time, and says about when that is not firm", () => {
    const moving = underWayRun();
    const last = lastMarkedStop(moving);
    expect(lateness(moving, last)?.text).toBe("4 min late");
    expect(lateness(moving, last && { ...last, timepoint: false })?.text).toBe(
      "about 4 min late"
    );
    expect(
      lateness({ ...moving, timetableStatus: "awaiting_confirmation" }, last)
        ?.text
    ).toBe("about 4 min late");
    expect(lateness(moving, stop(1, "A", "04:00", "04:00"))?.text).toBe(
      "on time"
    );
    expect(lateness(moving, stop(1, "A", "04:00", "03:58"))?.text).toBe(
      "2 min early"
    );
    expect(lateness(moving, stop(1, "A", null, "03:58"))).toBeNull();
  });

  it("shows lateness in the badge from three minutes, only while under way", () => {
    expect(lateBadge(underWayRun())).toBe("4 min late");
    expect(
      lateBadge(underWayRun({ stops: [stop(1, "A", "04:00", "04:02")] }))
    ).toBeNull();
    expect(lateBadge(underWayRun({ standing: "ended" }))).toBeNull();
  });

  it("calls a bus quiet after twenty minutes without a mark", () => {
    const moving = underWayRun();
    expect(quietMinutes(moving, Date.parse(at("04:38")))).toBeNull();
    expect(quietMinutes(moving, Date.parse(at("04:41")))).toBe(22);
    const unmarked = underWayRun({ stops: [] });
    expect(quietMinutes(unmarked, Date.parse(at("04:11")))).toBe(20);
  });
});

describe("drivers", () => {
  it("offers each driver of the board once, with their runs", () => {
    const [dario, keisha] = driversOnBoard([
      underWayRun(),
      lateRun(),
      lateRun({ departsAt: at("06:00") }),
      run(),
    ]);
    expect(dario).toMatchObject({ id: DARIO, name: "Dario Penn" });
    expect(dario?.runs).toHaveLength(2);
    expect(keisha?.name).toBe("Keisha Rowe");
  });

  it("tells no driver from a driver without a name", () => {
    expect(driverText(run())).toBe("No driver set");
    expect(driverText(run({ driverUserId: DARIO }))).toBe(
      "Driver without a name"
    );
  });

  it("takes a driver from yesterday to 14 days ahead, not on an ended run", () => {
    const now = Date.parse(at("04:24"));
    const on = (serviceDate: string) => takesDriver(run({ serviceDate }), now);
    expect(on("2027-01-10")).toBe(false);
    expect(on("2027-01-11")).toBe(true);
    expect(on("2027-01-26")).toBe(true);
    expect(on("2027-01-27")).toBe(false);
    expect(takesDriver(run({ status: "ended" }), now)).toBe(false);
  });
});

describe("the age of the board", () => {
  const checked = Date.parse(at("04:24"));

  it("is fresh, then behind, then old", () => {
    expect(boardAge(checked, checked + 40_000, false)).toEqual({
      behind: false,
      old: false,
      text: "less than a minute ago",
    });
    expect(boardAge(checked, checked + 80_000, false)).toMatchObject({
      behind: true,
      old: false,
    });
    expect(boardAge(checked, checked + 17 * 60_000, false)).toEqual({
      behind: true,
      old: true,
      text: "17 minutes ago",
    });
  });

  it("is behind at once when a refresh fails", () => {
    expect(boardAge(checked, checked + 1000, true).behind).toBe(true);
  });

  it("does not turn negative when the laptop's clock is behind", () => {
    expect(boardAge(checked, checked - 600_000, false).text).toBe(
      "less than a minute ago"
    );
  });

  it("writes long spans in hours", () => {
    expect(minutesText(1)).toBe("1 minute");
    expect(minutesText(60)).toBe("1 hour");
    expect(minutesText(135)).toBe("2 hours 15 min");
  });
});
