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
/** The office changes runs from yesterday up to this many days ahead. */
const CHANGE_AHEAD_DAYS = 14;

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

export function directionText(run: Pick<OfficeRunView, "direction">): string {
  return run.direction === "inbound" ? "to the airport" : "from the airport";
}

/** The driver as the board names them; an account may have no name. */
export function driverText(run: OfficeRunView): string {
  if (run.driverUserId === null) return "No driver set";
  return run.driverName ?? "Driver without a name";
}

/** A run in a button's name or a message: "4:10 am run, Route 2". */
export function runName(run: OfficeRunView): string {
  return `${leaves(run, run.serviceDate)} run, Route ${run.routeNumber}`;
}

/** A past moment; the date only when it is not today. */
export function momentText(moment: string, now: number): string {
  const day = grenadaDay(moment);
  const time = clock(moment);
  return day === grenadaDay(now) ? time : `${time}, ${dayLabel(day)}`;
}

/** Since when somebody handles the run. */
export function handledSince(run: OfficeRunView, now: number): string | null {
  return run.handledAt === null ? null : momentText(run.handledAt, now);
}

type Moments = Pick<
  OfficeRunView,
  "endedAt" | "endedPressedAt" | "startedAt" | "startedPressedAt"
>;

/** When the driver pressed Start; the API's own time when the phone's is unknown. */
export function startOf(run: Moments): string | null {
  return run.startedAt && (run.startedPressedAt ?? run.startedAt);
}

/** When the driver pressed End, in the same way. */
export function endOf(run: Moments): string | null {
  return run.endedAt && (run.endedPressedAt ?? run.endedAt);
}

/** Late or missed, and nobody has said yet that they are handling it. */
export function needsSomebody(run: OfficeRunView): boolean {
  return (
    run.handlerUserId === null &&
    (run.standing === "late" || run.standing === "missed")
  );
}

/** The address of one run: its service day and its trip. */
export function runHref(run: OfficeRunView): string {
  return `/bus/runs/${run.serviceDate}/${run.tripId}`;
}

export interface RunSections {
  /** Late to start: those that nobody is handling yet come first. */
  call: OfficeRunView[];
  cancelled: OfficeRunView[];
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
  const endTime = (run: OfficeRunView) =>
    Date.parse(endOf(run) ?? run.departsAt);
  return {
    call: having("late").sort(
      (a, b) => Number(needsSomebody(b)) - Number(needsSomebody(a))
    ),
    cancelled: having("cancelled"),
    ended: having("ended").sort((a, b) => endTime(b) - endTime(a)),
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

/** Ended or cancelled: nothing more is expected of the run. */
export function isOver(run: OfficeRunView): boolean {
  return run.status === "ended" || run.status === "cancelled";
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

/** A stop before the last mark, or on a run that is over, was never marked. */
export function stopMark(run: OfficeRunView, stop: RunStopView): StopMark {
  if (stop.reachedAt) return "marked";
  const last = lastMarkedStop(run)?.sequence ?? 0;
  return isOver(run) || stop.sequence < last ? "not_marked" : "to_come";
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
  const last = lastMarkedStop(run)?.reachedAt ?? startOf(run);
  if (!last) return null;
  const minutes = minutesBetween(last, now);
  return minutes >= QUIET_MINUTES ? minutes : null;
}

/** What else a driver has on this board; a cancelled run takes no time. */
export function otherRunsOf(
  driverId: string,
  run: OfficeRunView,
  runs: readonly OfficeRunView[]
): OfficeRunView[] {
  return runs.filter(
    (other) =>
      driverId !== "" &&
      other.driverUserId === driverId &&
      other.status !== "cancelled" &&
      (other.tripId !== run.tripId || other.serviceDate !== run.serviceDate)
  );
}

/** Whether the office may still change anything of a run of this day. */
export function inOfficeWindow(run: OfficeRunView, now: number): boolean {
  const today = grenadaDay(now);
  return (
    run.serviceDate >= addDays(today, -1) &&
    run.serviceDate <= addDays(today, CHANGE_AHEAD_DAYS)
  );
}

/** Whether the run still takes a driver, or can still be cancelled. */
export function canChange(run: OfficeRunView, now: number): boolean {
  return !isOver(run) && inOfficeWindow(run, now);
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

/** What to say of a board that was read `age` milliseconds ago. */
export function boardAge(age: number, failed: boolean): BoardAge {
  const minutes = Math.floor(age / MINUTE_MS);
  return {
    behind: failed || age > BEHIND_MS,
    old: age >= OLD_MS,
    text:
      minutes < 1 ? "less than a minute ago" : `${minutesText(minutes)} ago`,
  };
}
