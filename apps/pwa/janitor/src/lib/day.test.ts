import type { CleanerShift, CleanerVisit } from "@barrelsgd/api-client";
import { describe, expect, it } from "vitest";
import type { TodayData } from "@/lib/cleaner-api";
import {
  areaOfLabel,
  dayOf,
  nextArea,
  relevantDay,
  visitWaitsAt,
  withVisit,
} from "@/lib/day";
import type { WorkJobOf } from "@/lib/work-queue";

const LABEL = "v1.a7.sig";
const area = { buildingId: 1, code: "a7", dueAt: null, id: 7, name: "Lobby" };

function shift(
  id: string,
  workDate: string,
  startsAt: string,
  endsAt: string
): CleanerShift {
  return {
    areas: [area],
    endsAt,
    id,
    note: null,
    shiftName: id,
    startsAt,
    workDate,
    zoneId: 1,
    zoneName: "Terminal",
  };
}

const night = shift("night", "2026-12-09", "22:00", "06:00");
const morning = shift("morning", "2026-12-10", "06:10", "14:00");
const midnight = shift("midnight", "2026-12-11", "00:00", "06:00");
const data: TodayData = { shifts: [morning, midnight, night], visits: [] };

/** A Grenada wall time (UTC-4) on 10 December, or another day. */
const at = (clock: string, day = "2026-12-10") =>
  new Date(`${day}T${clock}:00-04:00`);

const scanAt = (when: Date): WorkJobOf => ({
  key: "k",
  kind: "scan",
  ownerId: "one",
  payload: { qrToken: LABEL, scannedAt: when.toISOString(), type: "scan" },
  status: "pending",
  storedAt: when.toISOString(),
});

const visit: CleanerVisit = {
  areaCode: "a7",
  areaId: 7,
  areaName: "Lobby",
  completedAt: null,
  id: "v",
  shiftAssignmentId: "morning",
  startedAt: at("07:00").toISOString(),
};

describe("the shift a scan belongs to", () => {
  it.each([
    ["05:59", "night"],
    ["06:04", "night"], // nearer to the end of the night
    ["06:05", "morning"], // as near to both: the one to come
    ["06:06", "morning"],
    ["06:20", "morning"],
  ])("at %s is %s", (clock, name) => {
    expect(areaOfLabel(data, LABEL, at(clock))?.shiftId).toBe(name);
  });

  it("is tomorrow's just before midnight", () => {
    expect(areaOfLabel(data, LABEL, at("23:50"))?.shiftId).toBe("midnight");
  });

  it("is none while no shift there is on", () => {
    const early = at("23:44");
    expect(areaOfLabel(data, LABEL, early)).toBeNull();
    // Tomorrow's area is not shown as visited for a scan the server refuses.
    const jobs = [scanAt(early)];
    const now = at("23:50");
    const day = dayOf(relevantDay(data, jobs, now), jobs, now);
    expect(day.stays).toEqual([]);
    expect(day.shifts.map(({ done }) => done.length)).toEqual([0, 0]);
  });

  it("does not change while the scan waits", () => {
    const jobs = [scanAt(at("05:55"))];
    // The night shift is long over; without its scan it would not be shown.
    const now = at("09:00");
    const day = dayOf(relevantDay(data, jobs, now), jobs, now);
    expect(
      day.shifts.map(({ shift: { id }, todo }) => [id, todo.length])
    ).toEqual([
      ["morning", 1],
      ["night", 0],
    ]);
    expect(day.stays).toHaveLength(1);
    expect(relevantDay(data, [], now).shifts).toEqual([morning]);
  });

  it("shows tomorrow's shift once it can be worked", () => {
    expect(relevantDay(data, [], at("23:40")).shifts).toEqual([morning]);
    expect(relevantDay(data, [], at("23:45")).shifts).toEqual([
      morning,
      midnight,
    ]);
  });
});

describe("nextArea where two shifts follow each other in one area", () => {
  const dueAt = (clock: string) => at(clock).toISOString();
  const early = {
    ...shift("early", "2026-12-10", "06:00", "14:00"),
    areas: [{ ...area, dueAt: dueAt("13:00") }],
  };
  const lateArea = { ...area, dueAt: dueAt("16:00") };
  const late = {
    ...shift("late", "2026-12-10", "14:00", "22:00"),
    areas: [lateArea],
  };
  const both: TodayData = { shifts: [early, late], visits: [] };

  it("recommends the shift that a scan made now counts for", () => {
    const next = (now: Date) => nextArea(dayOf(both, [], now), now)?.shiftId;
    expect(next(at("13:50"))).toBe("early");
    expect(next(at("14:10"))).toBe("late");
  });

  it("stops recommending it once it is done there", () => {
    const now = at("14:10");
    const done: TodayData = {
      shifts: [early, { ...late, areas: [{ ...area, dueAt: null }] }],
      visits: [
        {
          ...visit,
          completedAt: dueAt("14:08"),
          shiftAssignmentId: "late",
          startedAt: dueAt("14:05"),
        },
      ],
    };
    expect(nextArea(dayOf(done, [], now), now)).toBeNull();
  });
});

describe("visitWaitsAt", () => {
  const known: TodayData = { shifts: [morning], visits: [visit] };
  const job = (payload: WorkJobOf["payload"]): WorkJobOf => ({
    ...scanAt(at("07:00")),
    payload,
  });
  const scan = { key: "k", qrToken: LABEL, scannedAt: visit.startedAt };
  const OTHER = "v1.a8.sig";

  it.each([
    ["scan", job({ qrToken: LABEL, type: "scan" })],
    ["done", job({ areaName: "Lobby", type: "complete", visitId: "v" })],
    ["done", job({ areaName: "Lobby", scan, type: "complete-scan" })],
  ])("holds a new scan behind a waiting %s of that area only", (_, waiting) => {
    expect(visitWaitsAt(LABEL, known, [waiting])).toBe(true);
    expect(visitWaitsAt(OTHER, known, [waiting])).toBe(false);
    const refused = { ...waiting, status: "rejected" as const };
    expect(visitWaitsAt(LABEL, known, [refused])).toBe(false);
  });

  it("waits for a visit it cannot place", () => {
    const waiting = job({ areaName: "x", type: "complete", visitId: "gone" });
    expect(visitWaitsAt(OTHER, known, [waiting])).toBe(true);
  });
});

describe("withVisit", () => {
  it("replaces the visit, and never opens a finished one again", () => {
    const done = { ...visit, completedAt: at("07:10").toISOString() };
    const started = withVisit(data, visit);
    expect(started.visits).toEqual([visit]);
    const finished = withVisit(started, done);
    expect(finished.visits).toEqual([done]);
    expect(withVisit(finished, visit).visits).toEqual([done]);
  });
});
