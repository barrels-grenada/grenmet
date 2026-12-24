import type {
  CancelledBus,
  DriverRuns,
  NextBus,
  NextBusBoard,
  RunView,
  TimetableTripView,
} from "@barrelsgd/api-client";
import { momentOn } from "@/lib/clock";
import type { Timetable } from "@/lib/timetable";

// Typed test data in the shape of the API. Names are made up. Tuesday
// 12 January 2027 is the day of the drawings; the 11th to 17th is one week.

export const TUESDAY = "2027-01-12";
export const SUNDAY = "2027-01-17";
export const PHONE = "+1 473 555 0100";

/** A Grenada wall-clock time as the API sends it. */
export function at(time: string, day = TUESDAY): string {
  return momentOn(day, time).toISOString();
}

export const STOPS = [
  { id: 1, name: "Fern Valley", time: "04:10", timepoint: true },
  { id: 2, name: "Old Mill Junction", time: "04:22", timepoint: true },
  { id: 3, name: "Saltbox Bridge", time: "04:30", timepoint: false },
  { id: 4, name: "Palm Row", time: "04:38", timepoint: true },
  { id: 5, name: "Coral Bay", time: "04:50", timepoint: false },
  { id: 6, name: "Airport, staff gate", time: "05:20", timepoint: true },
] as const;

export const PALM_ROW = { id: 4, name: "Palm Row" } as const;

export function run(over: Partial<RunView> = {}): RunView {
  const day = over.serviceDate ?? TUESDAY;
  return {
    arrivesAt: at("05:20", day),
    busLabel: "Bus 4",
    cancelledAt: null,
    cancelReason: null,
    departsAt: at("04:10", day),
    direction: "inbound",
    endedAt: null,
    endedPressedAt: null,
    reopenKey: null,
    reopenUntil: null,
    routeId: 2,
    routeName: "North coast",
    routeNumber: 2,
    runId: 11,
    serviceDate: day,
    shiftName: "6:00 am",
    startedAt: null,
    startedPressedAt: null,
    status: "scheduled",
    stops: STOPS.map((stop, index) => ({
      reachedAt: null,
      reachedLate: false,
      scheduledAt: at(stop.time, day),
      sequence: index + 1,
      stopId: stop.id,
      stopName: stop.name,
      timepoint: stop.timepoint,
    })),
    timetableStatus: "confirmed",
    tripId: 101,
    undoStopKey: null,
    undoStopSequence: null,
    undoStopUntil: null,
    ...over,
  };
}

/** The run under way with these stops marked: `{ 1: "04:11" }`. */
export function driving(
  marked: Record<number, string>,
  over: Partial<RunView> = {}
): RunView {
  const base = run({ startedAt: at("04:10"), status: "under_way", ...over });
  return {
    ...base,
    stops: base.stops.map((stop) => ({
      ...stop,
      reachedAt: marked[stop.sequence]
        ? at(marked[stop.sequence] as string)
        : null,
    })),
  };
}

export const SECOND_RUN = run({
  arrivesAt: at("07:20"),
  departsAt: at("06:20"),
  direction: "outbound",
  runId: 12,
  tripId: 102,
});

export function driverRuns(
  runs: RunView[] = [run(), SECOND_RUN],
  day = TUESDAY
): DriverRuns {
  return { checkedAt: new Date().toISOString(), day, officePhone: PHONE, runs };
}

function trip(over: Partial<TimetableTripView>): TimetableTripView {
  const inbound = over.direction !== "outbound";
  return {
    arriveTime: "05:20",
    calendarId: 1,
    departTime: "04:10",
    direction: "inbound",
    id: 101,
    notes: null,
    routeId: 2,
    shiftId: 1,
    sourceRef: null,
    status: "confirmed",
    stops: inbound
      ? STOPS.map((stop, index) => ({
          sequence: index + 1,
          stopId: stop.id,
          stopName: stop.name,
          time: stop.time,
          timepoint: stop.timepoint,
        }))
      : [],
    ...over,
  };
}

const later = (stopTime: string, timepoint = true) => [
  {
    sequence: 1,
    stopId: 4,
    stopName: "Palm Row",
    time: stopTime,
    timepoint,
  },
];

const homeStops = (leaves: string, mine: string) => [
  {
    sequence: 1,
    stopId: 6,
    stopName: "Airport, staff gate",
    time: leaves,
    timepoint: true,
  },
  {
    sequence: 2,
    stopId: 4,
    stopName: "Palm Row",
    time: mine,
    timepoint: false,
  },
];

/** Monday to Saturday: 4:38, 5:15 and 12:38. Sundays and holidays: 5:45 and 1:15 pm. */
export function timetable(extra: TimetableTripView[] = []): Timetable {
  return {
    catalogue: {
      calendars: [
        {
          days: [
            "monday",
            "tuesday",
            "wednesday",
            "thursday",
            "friday",
            "saturday",
          ],
          id: 1,
          name: "Weekdays",
          runsOnPublicHolidays: false,
          slug: "mon_sat",
        },
        {
          days: ["sunday"],
          id: 2,
          name: "Sundays",
          runsOnPublicHolidays: true,
          slug: "sun_hol",
        },
      ],
      routes: [
        {
          active: true,
          description: null,
          id: 2,
          name: "North coast",
          number: 2,
        },
      ],
      shifts: [
        {
          endTime: "14:00",
          id: 1,
          name: "6:00 am",
          slug: "early",
          startTime: "06:00",
        },
        {
          endTime: "22:00",
          id: 2,
          name: "2:00 pm",
          slug: "late",
          startTime: "14:00",
        },
      ],
      stops: STOPS.map((stop) => ({
        active: true,
        code: null,
        id: stop.id,
        landmark: null,
        latitude: null,
        longitude: null,
        name: stop.name,
        routeNumbers: [2],
      })),
    },
    detail: {
      issues: [],
      trips: [
        trip({}),
        trip({ departTime: "04:47", id: 103, stops: later("05:15") }),
        trip({
          arriveTime: "13:20",
          departTime: "12:10",
          id: 104,
          shiftId: 2,
          stops: later("12:38"),
        }),
        trip({
          calendarId: 2,
          departTime: "05:17",
          id: 105,
          stops: later("05:45"),
        }),
        trip({
          arriveTime: "13:57",
          calendarId: 2,
          departTime: "12:47",
          id: 106,
          shiftId: 2,
          stops: later("13:15"),
        }),
        trip({
          arriveTime: "15:20",
          departTime: "14:20",
          direction: "outbound",
          id: 107,
          stops: homeStops("14:20", "15:02"),
        }),
        trip({
          arriveTime: "23:20",
          departTime: "22:20",
          direction: "outbound",
          id: 108,
          shiftId: 2,
          stops: homeStops("22:20", "23:02"),
        }),
        trip({
          arriveTime: "07:20",
          departTime: "06:20",
          direction: "outbound",
          id: 102,
          stops: homeStops("06:20", "07:02"),
        }),
        ...extra,
      ],
      version: {
        allowedActions: [],
        basedOnId: null,
        createdAt: at("08:00", "2026-12-20"),
        effectiveDate: "2027-01-04",
        id: 5,
        label: "January",
        notes: null,
        publishedAt: at("09:00", "2026-12-21"),
        sourceRef: null,
        state: "current",
        status: "published",
        tripCount: 8,
        updatedAt: at("08:00", "2026-12-20"),
      },
    },
  };
}

export function liveBus(over: Partial<NextBus> = {}): NextBus {
  return {
    basis: "timetable",
    busLabel: "Bus 4",
    departsAt: at("04:10"),
    direction: "inbound",
    lastStopName: null,
    lastStopReachedAt: null,
    lastStopReportedLate: false,
    minutesLateAtLastStop: null,
    minutesLateToStart: null,
    routeName: "North coast",
    routeNumber: 2,
    scheduledAt: at("04:38"),
    serviceDate: TUESDAY,
    shiftName: "6:00 am",
    stopsBefore: 3,
    timeApproximate: false,
    timetableStatus: "confirmed",
    tripId: 101,
    underWay: false,
    ...over,
  };
}

export const SEEN_BUS = liveBus({
  basis: "last_marked_stop",
  lastStopName: "Old Mill Junction",
  lastStopReachedAt: at("04:25"),
  minutesLateAtLastStop: 3,
  stopsBefore: 1,
  underWay: true,
});

/** Transport took the 4:38 out of today's service. */
export function cancelledBus(over: Partial<CancelledBus> = {}): CancelledBus {
  return {
    departsAt: at("04:10"),
    direction: "inbound",
    reason: "The bus has broken down.",
    routeName: "North coast",
    routeNumber: 2,
    runId: 11,
    scheduledAt: at("04:38"),
    serviceDate: TUESDAY,
    shiftName: "6:00 am",
    tripId: 101,
    ...over,
  };
}

export function board(over: Partial<NextBusBoard> = {}): NextBusBoard {
  return {
    buses: [liveBus()],
    cancelled: [],
    checkedAt: at("04:05"),
    firstBusTomorrow: null,
    justCalled: [],
    message: null,
    officePhone: PHONE,
    publicHoliday: false,
    publicHolidayTomorrow: false,
    stopId: PALM_ROW.id,
    stopName: PALM_ROW.name,
    ...over,
  };
}
