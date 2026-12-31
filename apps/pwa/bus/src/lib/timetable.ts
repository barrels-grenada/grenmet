// Planned times worked out on the phone from the published timetable
// (`GET /transport/timetable/current`). They serve when there is no signal, for
// the Times tab, and where the next-bus answer (at most three buses) does not
// reach. A planned time is always called planned.

import type {
  NextBus,
  ServiceCalendarView,
  TimetableTripView,
  TimetableVersionDetail,
  TransportCatalogue,
  TransportDirection,
} from "@barrelsgd/api-client";
import { transportWeekday } from "@barrelsgd/api-client";
import { addDays, momentOn, weekdayIndex } from "@/lib/clock";

const WEEK = Object.values(transportWeekday);
const WEEK_NAMES = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;

export interface Timetable {
  readonly catalogue: TransportCatalogue;
  readonly detail: TimetableVersionDetail;
}

/** Which way a rider goes. The API calls it inbound (to the airport) and outbound. */
export type Way = "work" | "home";

export function directionOf(way: Way): TransportDirection {
  return way === "work" ? "inbound" : "outbound";
}

export interface PlannedBus {
  readonly approximate: boolean;
  readonly arrivesAt: Date | null;
  readonly boardingStopId: number;
  readonly confirmed: boolean;
  readonly day: string;
  readonly departsAt: Date;
  readonly firstStopName: string | null;
  /**
   * The planned time at the rider's own stop. Null on the way home where the
   * timetable gives none: when the bus leaves is not when it arrives.
   */
  readonly mineAt: Date | null;
  readonly routeName: string;
  readonly routeNumber: number;
  readonly shiftName: string;
  readonly tripId: number;
}

/**
 * The planned time at a stop, as the API works it out. To the airport a stop
 * without its own time takes the last time given before it: the bus is not there
 * sooner. On the way home people get off there, so its time stays unknown.
 */
function timeAtStop(
  trip: TimetableTripView,
  stopId: number
): { approximate: boolean; time: string | null } | null {
  let known = trip.departTime;
  for (const [index, stop] of trip.stops.entries()) {
    known = stop.time ?? known;
    if (stop.stopId === stopId) {
      const unknown =
        stop.time === null && trip.direction === "outbound" && index > 0;
      return {
        approximate: stop.time === null || !stop.timepoint,
        time: unknown ? null : known,
      };
    }
  }
  return null;
}

function runsOn(
  calendar: ServiceCalendarView,
  day: string,
  holiday: boolean
): boolean {
  const weekday = WEEK[weekdayIndex(day)];
  return holiday
    ? calendar.runsOnPublicHolidays
    : weekday !== undefined && calendar.days.includes(weekday);
}

/** Every planned bus of a day that calls at the stop in that direction, in time order. */
export function plannedBuses(
  { catalogue, detail }: Timetable,
  stopId: number,
  way: Way,
  day: string,
  holiday: boolean
): PlannedBus[] {
  const calendars = new Set(
    catalogue.calendars
      .filter((calendar) => runsOn(calendar, day, holiday))
      .map((calendar) => calendar.id)
  );
  const found: PlannedBus[] = [];
  for (const trip of detail.trips) {
    const call =
      trip.direction === directionOf(way) && calendars.has(trip.calendarId)
        ? timeAtStop(trip, stopId)
        : null;
    const route = catalogue.routes.find((item) => item.id === trip.routeId);
    if (!(call && route)) {
      continue;
    }
    const first = trip.stops[0];
    found.push({
      approximate: call.approximate,
      arrivesAt:
        trip.arriveTime === null ? null : momentOn(day, trip.arriveTime),
      boardingStopId: way === "home" && first ? first.stopId : stopId,
      confirmed: trip.status === "confirmed",
      day,
      departsAt: momentOn(day, trip.departTime),
      firstStopName: first?.stopName ?? null,
      mineAt: call.time === null ? null : momentOn(day, call.time),
      routeName: route.name,
      routeNumber: route.number,
      shiftName:
        catalogue.shifts.find((shift) => shift.id === trip.shiftId)?.name ?? "",
      tripId: trip.id,
    });
  }
  return found.sort(
    (a, b) => boardingTime(a, way).getTime() - boardingTime(b, way).getTime()
  );
}

/** When the rider gets on: at the own stop to work, at the first stop home. */
export function boardingTime(
  bus: Pick<PlannedBus, "departsAt" | "mineAt">,
  way: Way
): Date {
  return way === "work" ? callTime(bus) : bus.departsAt;
}

/** Where a bus stands in the order of an answer: at the stop, else when it leaves. */
export function callTime(bus: Pick<PlannedBus, "departsAt" | "mineAt">): Date {
  return bus.mineAt ?? bus.departsAt;
}

/** How the server names a bus in its answers. */
type NamedBus = Pick<
  NextBus,
  "departsAt" | "routeNumber" | "serviceDate" | "shiftName" | "tripId"
>;

/**
 * The planned bus the server means. A newly published timetable gives the same
 * bus another trip id, and this phone may still hold the timetable before it, so
 * without that id the route, the shift and the departure name the bus.
 */
export function planOf(
  bus: NamedBus,
  plans: readonly PlannedBus[]
): PlannedBus | undefined {
  const thatDay = plans.filter((plan) => plan.day === bus.serviceDate);
  return (
    thatDay.find((plan) => plan.tripId === bus.tripId) ??
    thatDay.find(
      (plan) =>
        plan.routeNumber === bus.routeNumber &&
        plan.shiftName === bus.shiftName &&
        plan.departsAt.getTime() === Date.parse(bus.departsAt)
    )
  );
}

export interface TripStop {
  readonly approximate: boolean;
  readonly at: Date | null;
  readonly name: string;
  readonly stopId: number;
}

/** The planned stops of one trip on one day. Empty when the trip is not in this timetable. */
export function tripStops(
  { detail }: Timetable,
  tripId: number,
  day: string
): TripStop[] {
  const trip = detail.trips.find((item) => item.id === tripId);
  return (trip?.stops ?? []).map((stop) => ({
    approximate: !stop.timepoint,
    at: stop.time === null ? null : momentOn(day, stop.time),
    name: stop.stopName,
    stopId: stop.stopId,
  }));
}

export interface DayGroup {
  /** A date and holiday flag that stand for every day in the group. */
  readonly day: string;
  readonly holiday: boolean;
  readonly label: string;
}

/** Any Monday: the groups only need seven days in a row. */
const SAMPLE_MONDAY = "2026-01-05";

function rangeLabel(days: readonly number[], holiday: boolean): string {
  const names = days.map((index) => WEEK_NAMES[index] ?? "");
  const inARow = days.every((index, i) => index === (days[0] ?? 0) + i);
  const text =
    inARow && names.length > 2
      ? `${names[0]} to ${names.at(-1)}`
      : names.join(", ");
  if (!holiday) {
    return text;
  }
  return text === "" ? "Public holidays" : `${text} and public holidays`;
}

/** The days that share the same buses, such as "Monday to Saturday". */
export function dayGroups(catalogue: TransportCatalogue): DayGroup[] {
  const signature = (day: string, holiday: boolean) =>
    catalogue.calendars
      .filter((calendar) => runsOn(calendar, day, holiday))
      .map((calendar) => calendar.id)
      .join(",");
  const groups = new Map<string, { days: number[]; holiday: boolean }>();
  for (const index of WEEK.keys()) {
    const key = signature(addDays(SAMPLE_MONDAY, index), false);
    const group = groups.get(key) ?? { days: [], holiday: false };
    group.days.push(index);
    groups.set(key, group);
  }
  const holidayKey = signature(SAMPLE_MONDAY, true);
  const withHoliday = groups.get(holidayKey) ?? { days: [], holiday: true };
  withHoliday.holiday = true;
  groups.set(holidayKey, withHoliday);
  return [...groups.values()].map(({ days, holiday }) => ({
    day: addDays(SAMPLE_MONDAY, days[0] ?? 0),
    holiday: days.length === 0,
    label: rangeLabel(days, holiday),
  }));
}

const SHIFT_WORD = /shift/iu;

/** "for the Morning shift", without saying shift twice. */
export function shiftText(shiftName: string): string {
  return SHIFT_WORD.test(shiftName)
    ? `for the ${shiftName}`
    : `for the ${shiftName} shift`;
}
