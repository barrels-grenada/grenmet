import { describe, expect, it } from "vitest";
import { overview, overviewArea, shiftBoard } from "./test-fixtures";
import {
  areaFacts,
  byUrgency,
  cleanersOf,
  dateLine,
  hasNoCleaner,
  lateBy,
  rhythmText,
  shiftRun,
  shiftsAround,
  shiftTiming,
  shortList,
  when,
} from "./today";

const [morning, night] = shiftBoard.patterns;
if (!(morning && night)) throw new Error("the board needs two shifts");
const evening = {
  ...morning,
  endsAt: "22:00",
  id: 3,
  name: "Evening",
  startsAt: "14:00",
};
const three = [morning, evening, night];

// 9:48 am in Grenada.
const NOW = "2027-01-12T13:48:00Z";

const plain = (text: string) => text.replaceAll("\u00A0", " ");
const told = (runs: ReturnType<typeof shiftsAround>, now: string) =>
  runs.map(
    (run) => `${run.name} ${run.workDate} ${plain(shiftTiming(run, now))}`
  );

describe("shiftsAround", () => {
  it("gives the last, the running and the next shift", () => {
    expect(told(shiftsAround(three, NOW), NOW)).toEqual([
      "Night 2027-01-11 ended 6:00 am",
      "Morning 2027-01-12 now until 2:00 pm",
      "Evening 2027-01-12 from 2:00 pm",
    ]);
  });

  it("keeps a night shift on its own date past midnight", () => {
    const now = "2027-01-13T05:00:00Z"; // 1:00 am
    expect(told(shiftsAround(three, now), now)).toEqual([
      "Evening 2027-01-12 ended yesterday 10:00 pm",
      "Night 2027-01-12 now until 6:00 am",
      "Morning 2027-01-13 from 6:00 am",
    ]);
  });

  it("ends a shift at its end, and shows two that run together", () => {
    const now = "2027-01-12T18:00:00Z"; // 2:00 pm
    const day = {
      ...morning,
      endsAt: "16:00",
      id: 4,
      name: "Day",
      startsAt: "08:00",
    };
    expect(told(shiftsAround([...three, day], now), now)).toEqual([
      "Morning 2027-01-12 ended 2:00 pm",
      "Day 2027-01-12 now until 4:00 pm",
      "Evening 2027-01-12 now until 10:00 pm",
      "Night 2027-01-12 from 10:00 pm",
    ]);
  });

  it("knows tomorrow, leaves out retired shifts and needs none", () => {
    const now = "2027-01-12T19:00:00Z"; // 3:00 pm
    const runs = shiftsAround([morning, { ...evening, active: false }], now);
    expect(told(runs, now)).toEqual([
      "Morning 2027-01-12 ended 2:00 pm",
      "Morning 2027-01-13 from tomorrow 6:00 am",
    ]);
    expect(shiftsAround([], now)).toEqual([]);
  });
});

describe("shiftRun", () => {
  it("gives an older shift its day", () => {
    const run = shiftRun(night, "2027-01-04", NOW);
    expect(run.phase).toBe("ended");
    expect(plain(when(run.endsAt, NOW))).toBe("Tue 5 Jan, 6:00 am");
  });
});

describe("words", () => {
  it("says the day and the time at the airports", () => {
    expect(plain(dateLine(NOW))).toBe("Tuesday 12 January, 9:48 am");
  });

  it.each([
    [15, "every 15 minutes"],
    [60, "every hour"],
    [90, "every 90 minutes"],
    [480, "every 8 hours"],
    [1440, "once a day"],
    [4320, "every 3 days"],
    [null, null],
  ])("says how often: %s", (minutes, words) => {
    expect(rhythmText(minutes)).toBe(words);
  });

  it.each([
    [18, "18 min"],
    [60, "1 h"],
    [135, "2 h 15 min"],
  ])("says how late: %s", (minutes, words) => {
    expect(lateBy(minutes)).toBe(words);
  });

  it("cuts a long list and says how many are left", () => {
    expect(shortList(["A", "B", "C"])).toBe("A, B, C");
    expect(shortList(["A", "B", "C", "D", "E"])).toBe("A, B, C and 2 more");
  });

  it.each([
    [{ status: "late" as const }, "Every 30 minutes, last done 9:00 am"],
    [
      { lastCompletedAt: null, status: "late" as const },
      "Every 30 minutes, not done on this shift yet",
    ],
    [
      { status: "due" as const },
      "Due 9:30 am, every 30 minutes, last done 9:00 am",
    ],
    [{ status: "done" as const }, "9:00 am, next due 9:30 am"],
    [{ dueAt: null, status: "done" as const }, "9:00 am"],
    [{ status: "under_way" as const }, "Since 8:50 am, last done 9:00 am"],
    [
      { lastCompletedAt: null, status: "unfinished" as const },
      "Started 8:50 am, not marked as done",
    ],
    [{ status: "missed" as const }, "No visit on this shift"],
    [
      { status: "not_planned" as const },
      "Nobody is set for this area on this shift",
    ],
    [
      { lastCompletedAt: null, status: "unknown" as const },
      "Every 30 minutes, not done on this shift yet",
    ],
    [
      { dueAt: null, sentLater: true, status: "done" as const },
      "9:00 am, sent later by the phone",
    ],
  ])("tells the facts of an area: %o", (change, words) => {
    expect(plain(areaFacts({ ...overviewArea, ...change }, NOW))).toBe(words);
  });
});

describe("order and gaps", () => {
  it("puts the longest late first, then missed, and the unplanned last", () => {
    const areas = [
      {
        ...overviewArea,
        areaName: "unplanned",
        minutesLate: null,
        status: "not_planned" as const,
      },
      {
        ...overviewArea,
        areaName: "done",
        minutesLate: null,
        status: "done" as const,
      },
      { ...overviewArea, areaName: "8 late", minutesLate: 8 },
      {
        ...overviewArea,
        areaName: "missed",
        minutesLate: null,
        status: "missed" as const,
      },
      { ...overviewArea, areaName: "18 late", minutesLate: 18 },
    ];
    expect(areas.sort(byUrgency).map((area) => area.areaName)).toEqual([
      "18 late",
      "8 late",
      "missed",
      "done",
      "unplanned",
    ]);
  });

  it("names everybody once, those without an account last", () => {
    const [maria] = overviewArea.assigned;
    if (!maria) throw new Error("the fixture has a cleaner");
    const people = [
      { ...maria, name: null, staffId: "nameless" },
      maria,
      { ...maria, name: "Zoe Peters", staffId: "zoe" },
    ];
    expect(
      cleanersOf(
        overview([
          { ...overviewArea, assigned: people },
          { ...overviewArea, areaId: 11, assigned: [maria] },
        ])
      ).map((person) => person.name)
    ).toEqual(["Maria Joseph", "Zoe Peters", null]);
  });

  it("calls a shift without a cleaner a gap only when nobody came either", () => {
    const empty = overview([
      {
        ...overviewArea,
        assigned: [],
        minutesLate: null,
        status: "not_planned",
      },
    ]);
    expect(hasNoCleaner(empty)).toBe(true);
    const visited = overview([
      { ...overviewArea, assigned: [], minutesLate: null, status: "done" },
    ]);
    expect(hasNoCleaner(visited)).toBe(false);
    expect(hasNoCleaner(overview([]))).toBe(false);
  });
});
