// The rider's one question, answered: which bus is next at my stop, and how
// sure is that. It joins the server's next-bus answer with the saved timetable.
// Pure. It never estimates: a time is planned, or it was marked by a driver.

import type { NextBus, NextBusBoard } from "@barrelsgd/api-client";
import { addDays, dayOf, MINUTE_MS } from "@/lib/clock";
import type { PlannedBus, Timetable, Way } from "@/lib/timetable";
import { boardingTime, directionOf, plannedBuses } from "@/lib/timetable";

/** An answer older than this says nothing about where the bus is now. */
export const BOARD_FRESH_MS = 3 * MINUTE_MS;
/** The API gives at most this many buses, both directions together. */
const BOARD_LIMIT = 3;
/** A planned bus stays on screen this long after its time: it may be late. */
const PLAN_GRACE_MS = 10 * MINUTE_MS;
/** A bus home that has started can still be boarded this long after its time. */
const LEAVING_MS = 10 * MINUTE_MS;
/** From here "not started" is a warning (the office is told at the same moment). */
export const LATE_START_MINUTES = 10;

export interface ShownBus extends PlannedBus {
  /** What the server knows about it now; null for a bus from the timetable only. */
  readonly live: NextBus | null;
}

export interface RiderAnswer {
  /** Up to two more buses today. */
  readonly after: readonly ShownBus[];
  readonly bus: ShownBus | null;
  /** True or false when the server said so today; null when nobody has. */
  readonly holiday: boolean | null;
  /** The last bus of today that has gone. */
  readonly lastLeft: Date | null;
  /** On a holiday: the everyday bus people expect that does not run. */
  readonly notToday: Date | null;
  readonly source: "live" | "saved" | "nothing";
  readonly tomorrow: ShownBus | null;
}

export interface RiderQuestion {
  readonly board: NextBusBoard | null;
  readonly now: Date;
  readonly stopId: number;
  readonly timetable: Timetable | null;
  readonly way: Way;
}

export function isFresh(board: NextBusBoard | null, now: Date): boolean {
  return (
    board !== null &&
    Math.abs(now.getTime() - Date.parse(board.checkedAt)) < BOARD_FRESH_MS
  );
}

function fromLive(
  live: NextBus,
  plans: readonly PlannedBus[],
  stopId: number
): ShownBus {
  const plan = plans.find(
    (item) => item.tripId === live.tripId && item.day === live.serviceDate
  );
  return {
    approximate: live.timeApproximate,
    arrivesAt: plan?.arrivesAt ?? null,
    boardingStopId: plan?.boardingStopId ?? stopId,
    confirmed: live.timetableStatus === "confirmed",
    day: live.serviceDate,
    departsAt: new Date(live.departsAt),
    firstStopName: plan?.firstStopName ?? null,
    live,
    mineAt: new Date(live.scheduledAt),
    routeName: live.routeName,
    routeNumber: live.routeNumber,
    shiftName: live.shiftName,
    tripId: live.tripId,
  };
}

/** A bus home that has left the airport is no use to somebody standing there. */
function canStillBoard(live: NextBus, way: Way, now: Date): boolean {
  if (way === "work" || !live.underWay) {
    return true;
  }
  return (
    live.lastStopReachedAt === null &&
    now.getTime() <= Date.parse(live.departsAt) + LEAVING_MS
  );
}

const own = (bus: PlannedBus): ShownBus => ({ ...bus, live: null });

const timeOf = (bus: PlannedBus, way: Way): number =>
  boardingTime(bus, way).getTime();

/** The fresh answer, read on in the timetable where the API cut it off. */
function comingLive(
  live: NextBusBoard,
  plans: readonly PlannedBus[],
  { now, stopId, way }: RiderQuestion
): ShownBus[] {
  const coming = live.buses
    .filter(
      (bus) =>
        bus.direction === directionOf(way) && canStillBoard(bus, way, now)
    )
    .map((bus) => fromLive(bus, plans, stopId));
  if (live.buses.length < BOARD_LIMIT) {
    return coming;
  }
  // An earlier planned bus that is not in the answer has ended: leave it out.
  const cutAt = Math.max(
    ...live.buses.map((bus) => Date.parse(bus.scheduledAt))
  );
  const answered = new Set(
    live.buses.map((bus) => `${bus.tripId}:${bus.serviceDate}`)
  );
  const later = plans.filter(
    (bus) =>
      bus.mineAt.getTime() >= cutAt &&
      timeOf(bus, way) >= now.getTime() &&
      !answered.has(`${bus.tripId}:${bus.day}`)
  );
  return [...coming, ...later.map(own)];
}

function firstTomorrow(
  live: NextBusBoard | null,
  planned: readonly PlannedBus[],
  { stopId, way }: RiderQuestion
): ShownBus | null {
  const first = live?.firstBusTomorrow;
  if (first && first.direction === directionOf(way)) {
    return fromLive(first, planned, stopId);
  }
  return planned[0] ? own(planned[0]) : null;
}

export function answerRider(question: RiderQuestion): RiderAnswer {
  const { board, now, stopId, timetable, way } = question;
  const live = isFresh(board, now) ? board : null;
  const today = dayOf(now);
  // A holiday the server named holds for that whole day, also without signal.
  const holiday =
    board !== null && dayOf(new Date(board.checkedAt)) === today
      ? board.publicHoliday
      : null;
  const nothing: RiderAnswer = {
    after: [],
    bus: null,
    holiday,
    lastLeft: null,
    notToday: null,
    source: "nothing",
    tomorrow: null,
  };
  if (live === null && timetable === null) {
    return nothing;
  }
  const plansOn = (day: string, onHoliday: boolean): PlannedBus[] =>
    timetable ? plannedBuses(timetable, stopId, way, day, onHoliday) : [];
  const stillDue = (bus: PlannedBus) =>
    timeOf(bus, way) + PLAN_GRACE_MS >= now.getTime();
  const todays = plansOn(today, holiday ?? false);
  const plans = [...plansOn(addDays(today, -1), false), ...todays];
  const coming = (
    live ? comingLive(live, plans, question) : plans.filter(stillDue).map(own)
  ).sort((a, b) => timeOf(a, way) - timeOf(b, way));
  const everyday = holiday
    ? plansOn(today, false).find(
        (bus) =>
          stillDue(bus) &&
          !todays.some((other) => timeOf(other, way) === timeOf(bus, way))
      )
    : undefined;
  const answer: RiderAnswer = {
    ...nothing,
    after: coming.slice(1, BOARD_LIMIT),
    bus: coming[0] ?? null,
    notToday: everyday ? boardingTime(everyday, way) : null,
    source: live ? "live" : "saved",
  };
  if (answer.bus) {
    return answer;
  }
  const last = plans.findLast((bus) => timeOf(bus, way) < now.getTime());
  return {
    ...answer,
    lastLeft: last ? boardingTime(last, way) : null,
    tomorrow: firstTomorrow(live, plansOn(addDays(today, 1), false), question),
  };
}

const HOME_BOARDING_MS = 15 * MINUTE_MS;
const BOARDING_BEFORE_MS = 5 * MINUTE_MS;
const BOARDING_AFTER_MS = 60 * MINUTE_MS;

/**
 * Whether "I am on the bus" shows. With signal: while the bus is running, or
 * from 15 minutes before a bus home leaves. Without: around the planned time.
 */
export function canCheckIn(bus: ShownBus, way: Way, now: Date): boolean {
  if (bus.live) {
    return (
      bus.live.underWay ||
      (way === "home" &&
        now.getTime() >= bus.departsAt.getTime() - HOME_BOARDING_MS)
    );
  }
  const at = boardingTime(bus, way).getTime();
  const before = way === "home" ? HOME_BOARDING_MS : BOARDING_BEFORE_MS;
  return (
    now.getTime() >= at - before - (bus.approximate ? BOARDING_BEFORE_MS : 0) &&
    now.getTime() <= at + BOARDING_AFTER_MS
  );
}
