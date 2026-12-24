import type { OfficeRunView, RunBoard } from "@barrelsgd/api-client";

// Made-up runs for the tests of the bus board. The day is Tuesday 12 January
// 2027; Grenada is four hours behind UTC all year.
export const DAY = "2027-01-12";

/** A Grenada wall-clock time as the API sends it, "04:10" on `day`. */
export function at(time: string, day = DAY): string {
  return new Date(`${day}T${time}:00-04:00`).toISOString();
}

export const DARIO = "00000000-0000-4000-8000-000000000001";
export const KEISHA = "00000000-0000-4000-8000-000000000002";
/** The person at the desk in the tests, and a colleague. */
export const ROSA = "00000000-0000-4000-8000-000000000003";
export const OWEN = "00000000-0000-4000-8000-000000000004";

export function stop(
  sequence: number,
  stopName: string,
  scheduled: string | null,
  reached: string | null = null
): OfficeRunView["stops"][number] {
  return {
    reachedAt: reached === null ? null : at(reached),
    reachedLate: false,
    scheduledAt: scheduled === null ? null : at(scheduled),
    sequence,
    stopId: sequence,
    stopName,
    timepoint: true,
  };
}

let nextTrip = 1000;

export function run(overrides: Partial<OfficeRunView> = {}): OfficeRunView {
  nextTrip += 1;
  return {
    arrivesAt: at("05:30"),
    busLabel: null,
    cancelledAt: null,
    cancelReason: null,
    checkIns: 0,
    departsAt: at("04:10"),
    direction: "inbound",
    driverName: null,
    driverUserId: null,
    endedAt: null,
    endedPressedAt: null,
    handledAt: null,
    handlerName: null,
    handlerUserId: null,
    reopenKey: null,
    reopenUntil: null,
    routeId: 2,
    routeName: "North coast",
    routeNumber: 2,
    runId: null,
    serviceDate: DAY,
    shiftName: "Morning",
    standing: "scheduled",
    startedAt: null,
    startedLate: false,
    startedPressedAt: null,
    status: "scheduled",
    stops: [stop(1, "Fern Valley", "04:10"), stop(2, "Airport", "05:30")],
    timetableStatus: "confirmed",
    tripId: nextTrip,
    undoStopKey: null,
    undoStopSequence: null,
    undoStopUntil: null,
    ...overrides,
  };
}

export const lateRun = (overrides: Partial<OfficeRunView> = {}) =>
  run({
    busLabel: "Bus 4",
    driverName: "Dario Penn",
    driverUserId: DARIO,
    standing: "late",
    ...overrides,
  });

export const underWayRun = (overrides: Partial<OfficeRunView> = {}) =>
  run({
    busLabel: "Bus 1",
    checkIns: 12,
    departsAt: at("03:50"),
    driverName: "Keisha Rowe",
    driverUserId: KEISHA,
    routeName: "Harbour",
    routeNumber: 5,
    standing: "under_way",
    startedAt: at("03:51"),
    status: "under_way",
    stops: [
      stop(1, "Harbour Gate", "03:50", "03:51"),
      stop(2, "Saltbox Bridge", "04:00"),
      stop(3, "Upper Field", "04:15", "04:19"),
      stop(4, "Airport", "04:50"),
    ],
    ...overrides,
  });

export const cancelledRun = (overrides: Partial<OfficeRunView> = {}) =>
  run({
    cancelledAt: at("04:05"),
    cancelReason: "The road at Upper Field is closed",
    standing: "cancelled",
    status: "cancelled",
    ...overrides,
  });

/** Dario had the 4:10 am run, which a newer timetable does not have. */
export const LOST: RunBoard["lostAssignments"][number] = {
  cancelled: false,
  departsAt: at("04:10"),
  direction: "inbound",
  driverName: "Dario Penn",
  driverUserId: DARIO,
  routeName: "North coast",
  routeNumber: 2,
  serviceDate: DAY,
};

export const board = (
  runs: OfficeRunView[],
  day = DAY,
  checkedAt = at("04:24"),
  lostAssignments: RunBoard["lostAssignments"] = []
): RunBoard => ({
  checkedAt,
  day,
  lostAssignments,
  runs,
});
