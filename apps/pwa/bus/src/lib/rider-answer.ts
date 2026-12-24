// The rider's one question, answered: which bus is next at my stop, and how
// sure is that. It joins the server's next-bus answer with the saved timetable.
// Pure. It never estimates: a time is planned, or it was marked by a driver.

import type {
  CancelledBus,
  NextBus,
  NextBusBoard,
} from "@barrelsgd/api-client";
import { addDays, dayOf, MINUTE_MS } from "@/lib/clock";
import type { KeptCheckIn } from "@/lib/phone-store";
import type { PlannedBus, Timetable, Way } from "@/lib/timetable";
import {
  boardingTime,
  directionOf,
  plannedBuses,
  planOf,
} from "@/lib/timetable";

/** An answer older than this says nothing about where the bus is now. */
export const BOARD_FRESH_MS = 3 * MINUTE_MS;
/** The API gives at most this many buses. */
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

/** A bus Transport took out of today's service. */
export interface CancelledShown {
  /** When the rider would have got on: at the own stop, or where the bus home leaves. */
  readonly at: Date;
  readonly key: string;
  readonly reason: string;
  readonly routeNumber: number;
}

/** A cancellation the server named, and the stop it was asked for. */
export interface KnownCancellation {
  readonly bus: CancelledBus;
  readonly stopId: number;
}

export interface RiderAnswer {
  /** Up to two more buses today. */
  readonly after: readonly ShownBus[];
  readonly bus: ShownBus | null;
  readonly cancelled: readonly CancelledShown[];
  /** True or false when the server said so today; null when nobody has. */
  readonly holiday: boolean | null;
  /** The server has a public holiday for tomorrow; false says nothing. */
  readonly holidayTomorrow: boolean;
  /** Buses the driver marked at the boarding stop a short time ago: still open for check-in. */
  readonly justCalled: readonly ShownBus[];
  /** The last bus of today that has gone. */
  readonly lastLeft: Date | null;
  /** On a holiday: the everyday bus people expect that does not run. */
  readonly notToday: Date | null;
  readonly source: "live" | "saved" | "nothing";
  readonly tomorrow: ShownBus | null;
}

export interface RiderQuestion {
  readonly board: NextBusBoard | null;
  /** The cancellations kept on this phone: they count while there is no live answer. */
  readonly known?: readonly KnownCancellation[];
  readonly now: Date;
  /** The answer for the other way: a public holiday holds for both. */
  readonly otherBoard?: NextBusBoard | null;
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
  const plan = planOf(live, plans);
  return {
    approximate: live.timeApproximate,
    arrivesAt: plan?.arrivesAt ?? null,
    boardingStopId: plan?.boardingStopId ?? stopId,
    confirmed: live.timetableStatus === "confirmed",
    day: live.serviceDate,
    departsAt: new Date(live.departsAt),
    firstStopName: plan?.firstStopName ?? null,
    live,
    mineAt: live.scheduledAt === null ? null : new Date(live.scheduledAt),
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
    ...live.buses.map((bus) =>
      Date.parse(
        way === "work" ? (bus.scheduledAt ?? bus.departsAt) : bus.departsAt
      )
    )
  );
  const answered = new Set(live.buses.map((bus) => planOf(bus, plans)));
  const later = plans.filter(
    (bus) =>
      timeOf(bus, way) >= cutAt &&
      timeOf(bus, way) >= now.getTime() &&
      !answered.has(bus)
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
  // With room left in its answer the server looked at tomorrow too: no bus then
  // means none runs, whatever the timetable says.
  if (live && live.buses.length < BOARD_LIMIT) {
    return null;
  }
  return planned[0] ? own(planned[0]) : null;
}

/**
 * Whether Transport cancelled the bus of this check-in, by all this phone has heard.
 * The run names the bus: two can leave together, and a new timetable gives the same
 * run another trip. Before the server has taken the check-in only the trip is known.
 */
export function cancellationOf(
  checkIn: KeptCheckIn,
  known: readonly KnownCancellation[]
): CancelledBus | null {
  const named = known.find(({ bus }) =>
    checkIn.runId === null
      ? bus.tripId === checkIn.tripId && bus.serviceDate === checkIn.day
      : bus.runId === checkIn.runId
  );
  return named?.bus ?? null;
}

/** When the rider would have got on a cancelled bus; null when it does not call here. */
function missedAt(
  { bus, stopId }: KnownCancellation,
  plan: PlannedBus | undefined,
  question: RiderQuestion
): Date | null {
  if (stopId === question.stopId) {
    return new Date(
      question.way === "work"
        ? (bus.scheduledAt ?? bus.departsAt)
        : bus.departsAt
    );
  }
  return plan ? boardingTime(plan, question.way) : null;
}

/** The cancelled buses in time order, and the planned ones that are gone with them. */
function cancellations(
  named: readonly KnownCancellation[],
  planned: readonly PlannedBus[],
  question: RiderQuestion
) {
  const shown = new Map<string, CancelledShown>();
  const gone = new Set<PlannedBus>();
  for (const known of named) {
    const { bus } = known;
    if (bus.direction !== directionOf(question.way)) {
      continue;
    }
    const plan = planOf(bus, planned);
    if (plan) {
      gone.add(plan);
    }
    const at = missedAt(known, plan, question);
    if (at) {
      const key = `${bus.tripId}:${bus.serviceDate}`;
      shown.set(key, {
        at,
        key,
        reason: bus.reason,
        routeNumber: bus.routeNumber,
      });
    }
  }
  const cancelled = [...shown.values()].sort(
    (a, b) => a.at.getTime() - b.at.getTime()
  );
  return { cancelled, gone };
}

/** True or false when the server said so today, in the answer for either way. */
function holidayToday(
  boards: readonly (NextBusBoard | null | undefined)[],
  today: string
): boolean | null {
  const said = boards.find(
    (board) => board && dayOf(new Date(board.checkedAt)) === today
  );
  return said?.publicHoliday ?? null;
}

export function answerRider(question: RiderQuestion): RiderAnswer {
  const { board, now, stopId, timetable, way } = question;
  const live = isFresh(board, now) ? board : null;
  const today = dayOf(now);
  // A holiday the server named holds for that whole day, also without signal.
  const holiday = holidayToday([board, question.otherBoard], today);
  const holidayTomorrow = [board, question.otherBoard].some(
    (item) =>
      item?.publicHolidayTomorrow && dayOf(new Date(item.checkedAt)) === today
  );
  const nothing: RiderAnswer = {
    after: [],
    bus: null,
    cancelled: [],
    holiday,
    holidayTomorrow,
    justCalled: [],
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
  const planned = [...plansOn(addDays(today, -1), false), ...todays];
  const tomorrows = plansOn(addDays(today, 1), holidayTomorrow);
  // Without signal what the server said still counts: a cancelled bus stays cancelled.
  const { cancelled, gone } = cancellations(
    live
      ? live.cancelled.map((bus) => ({ bus, stopId }))
      : (question.known ?? []),
    [...planned, ...tomorrows],
    question
  );
  const runs = (bus: PlannedBus) => !gone.has(bus);
  const plans = planned.filter(runs);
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
    cancelled: live
      ? cancelled
      : cancelled.filter(
          (bus) => bus.at.getTime() + PLAN_GRACE_MS >= now.getTime()
        ),
    justCalled: (live?.justCalled ?? [])
      .filter((bus) => bus.direction === directionOf(way))
      .map((bus) => fromLive(bus, plans, stopId)),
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
    tomorrow: firstTomorrow(live, tomorrows.filter(runs), question),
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
