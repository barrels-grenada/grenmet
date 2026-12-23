// Pure helpers for the staff-bus runs board (`/api/v1/transport/admin/runs`).
// Kept React-free so they are unit-testable. Every time is a Grenada time, and
// nothing here estimates an arrival: a time is planned or it was marked.
import type { OfficeRunView, RunStopView } from "@barrelsgd/api-client";

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;

/** From this many minutes late at the last marked stop the badge says so. */
const LATE_BADGE_MINUTES = 3;
/** A bus with no mark for this long is called quiet, never broken down. */
const QUIET_MINUTES = 20;
/** The API sets drivers from yesterday up to this many days ahead. */
const ASSIGN_AHEAD_DAYS = 14;

const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const GRENADA_PARTS = new Intl.DateTimeFormat("en-US", {
  day: "2-digit",
  hour: "2-digit",
  hourCycle: "h23",
  minute: "2-digit",
  month: "2-digit",
  timeZone: "America/Grenada",
  year: "numeric",
});

function grenadaParts(moment: Date | number | string) {
  const parts = new Map(
    GRENADA_PARTS.formatToParts(new Date(moment)).map((part) => [
      part.type,
      part.value,
    ])
  );
  const part = (name: Intl.DateTimeFormatPartTypes) => parts.get(name) ?? "";
  return {
    day: `${part("year")}-${part("month")}-${part("day")}`,
    hour: Number(part("hour")),
    minute: part("minute"),
  };
}

/** The Grenada calendar day of a moment, "2027-01-12". */
export function grenadaDay(moment: Date | number | string): string {
  return grenadaParts(moment).day;
}

/** The Grenada clock at a moment, "4:10 am", never broken over two lines. */
export function clock(moment: Date | number | string): string {
  const { hour, minute } = grenadaParts(moment);
  return `${hour % 12 || 12}:${minute}\u00a0${hour >= 12 ? "pm" : "am"}`;
}

/** "2027-01-12" as "Tuesday 12 January"; a calendar day is never shifted. */
export function dayLabel(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  return `${WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
}

export function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/** A real calendar day from the address bar, or null. */
export function parseDay(value: unknown): string | null {
  if (typeof value !== "string" || !DAY_PATTERN.test(value)) return null;
  const time = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(time)) return null;
  return new Date(time).toISOString().slice(0, 10) === value ? value : null;
}

/** When a run leaves; the date is added when it is not the board's own day. */
export function leaves(run: OfficeRunView, boardDay: string): string {
  const day = grenadaDay(run.departsAt);
  const time = clock(run.departsAt);
  return day === boardDay ? time : `${time}, ${dayLabel(day)}`;
}

export function directionText(run: OfficeRunView): string {
  return run.direction === "inbound" ? "to the airport" : "from the airport";
}

/** The driver as the board names them; an account may have no name. */
export function driverText(run: OfficeRunView): string {
  if (run.driverUserId === null) return "No driver set";
  return run.driverName ?? "Driver without a name";
}

/** The address of one run: its service day and its trip. */
export function runHref(run: OfficeRunView): string {
  return `/bus/runs/${run.serviceDate}/${run.tripId}`;
}

export interface RunSections {
  /** Late to start: somebody should pick up the phone. */
  call: OfficeRunView[];
  ended: OfficeRunView[];
  later: OfficeRunView[];
  missed: OfficeRunView[];
  underWay: OfficeRunView[];
}

/**
 * The runs by what they need. The API decides the standing; this only orders
 * them: by departure, with the run that ended last first.
 */
export function sectionRuns(runs: readonly OfficeRunView[]): RunSections {
  const sorted = [...runs].sort(
    (a, b) =>
      Date.parse(a.departsAt) - Date.parse(b.departsAt) ||
      a.routeNumber - b.routeNumber ||
      a.tripId - b.tripId
  );
  const having = (standing: OfficeRunView["standing"]) =>
    sorted.filter((run) => run.standing === standing);
  const endOf = (run: OfficeRunView) =>
    Date.parse(run.endedAt ?? run.departsAt);
  return {
    call: having("late"),
    ended: having("ended").sort((a, b) => endOf(b) - endOf(a)),
    later: having("scheduled"),
    missed: having("missed"),
    underWay: having("under_way"),
  };
}

function minutesBetween(from: number | string, to: number | string): number {
  const ms = new Date(to).getTime() - new Date(from).getTime();
  // `|| 0` keeps -0 out of the text.
  return Math.trunc(ms / MINUTE_MS) || 0;
}

export function minutesText(minutes: number): string {
  if (minutes < 60) return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const hoursText = `${hours} ${hours === 1 ? "hour" : "hours"}`;
  return rest === 0 ? hoursText : `${hoursText} ${rest} min`;
}

/** Minutes past the planned departure, or null while it is not past. */
export function minutesPastDeparture(
  run: OfficeRunView,
  now: number
): number | null {
  const minutes = minutesBetween(run.departsAt, now);
  return minutes >= 1 ? minutes : null;
}

export type StopMark = "marked" | "not_marked" | "to_come";

/** The furthest stop the driver marked, whatever order the marks came in. */
export function lastMarkedStop(run: OfficeRunView): RunStopView | null {
  let last: RunStopView | null = null;
  for (const stop of run.stops) {
    if (stop.reachedAt && stop.sequence > (last?.sequence ?? 0)) last = stop;
  }
  return last;
}

/** A stop before the last mark, or on an ended run, was never marked. */
export function stopMark(run: OfficeRunView, stop: RunStopView): StopMark {
  if (stop.reachedAt) return "marked";
  const last = lastMarkedStop(run)?.sequence ?? 0;
  return run.status === "ended" || stop.sequence < last
    ? "not_marked"
    : "to_come";
}

/**
 * How a marked stop compares with its planned time, or null when it has none.
 * A planned time that is not an exact one, or not confirmed, says "about".
 */
export function lateness(
  run: OfficeRunView,
  stop: RunStopView | null
): { minutes: number; text: string } | null {
  if (!(stop?.reachedAt && stop.scheduledAt)) return null;
  const minutes = minutesBetween(stop.scheduledAt, stop.reachedAt);
  if (minutes === 0) return { minutes, text: "on time" };
  const about =
    stop.timepoint && run.timetableStatus !== "awaiting_confirmation"
      ? ""
      : "about ";
  const word = minutes > 0 ? "late" : "early";
  return { minutes, text: `${about}${Math.abs(minutes)} min ${word}` };
}

/** The lateness an under-way run shows in its badge, or null. */
export function lateBadge(run: OfficeRunView): string | null {
  if (run.standing !== "under_way") return null;
  const late = lateness(run, lastMarkedStop(run));
  return late && late.minutes >= LATE_BADGE_MINUTES ? late.text : null;
}

/** Minutes since the driver's last mark once that is long, or null. */
export function quietMinutes(run: OfficeRunView, now: number): number | null {
  if (run.standing !== "under_way") return null;
  const last = lastMarkedStop(run)?.reachedAt ?? run.startedAt;
  if (!last) return null;
  const minutes = minutesBetween(last, now);
  return minutes >= QUIET_MINUTES ? minutes : null;
}

export interface KnownDriver {
  id: string;
  name: string;
  runs: OfficeRunView[];
}

/**
 * The drivers already on this board, each with their runs. It stands in for the
 * driver list the API does not offer yet, so it can only offer these people.
 */
export function driversOnBoard(runs: readonly OfficeRunView[]): KnownDriver[] {
  const drivers = new Map<string, KnownDriver>();
  for (const run of runs) {
    if (run.driverUserId === null) continue;
    const known = drivers.get(run.driverUserId) ?? {
      id: run.driverUserId,
      name: driverText(run),
      runs: [],
    };
    known.runs.push(run);
    drivers.set(run.driverUserId, known);
  }
  return [...drivers.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Whether the API would still take a driver for this run. */
export function takesDriver(run: OfficeRunView, now: number): boolean {
  const today = grenadaDay(now);
  return (
    run.status !== "ended" &&
    run.serviceDate >= addDays(today, -1) &&
    run.serviceDate <= addDays(today, ASSIGN_AHEAD_DAYS)
  );
}

/** From this age a board is told in the past tense and calls for nothing. */
const OLD_MS = 2 * MINUTE_MS;
/** Two refreshes of 30 seconds missed, whatever the reason. */
const BEHIND_MS = 75_000;

export interface BoardAge {
  /** The board is not being refreshed: say so. */
  behind: boolean;
  old: boolean;
  text: string;
}

export function boardAge(
  checkedAt: number,
  now: number,
  failed: boolean
): BoardAge {
  const age = Math.max(0, now - checkedAt);
  const minutes = Math.floor(age / MINUTE_MS);
  return {
    behind: failed || age > BEHIND_MS,
    old: age >= OLD_MS,
    text:
      minutes < 1 ? "less than a minute ago" : `${minutesText(minutes)} ago`,
  };
}
