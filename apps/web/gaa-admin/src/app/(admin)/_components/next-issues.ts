import type { ShiftDuty, TafIssueTime } from "@barrelsgd/api-client";
import type { ProductKind } from "@barrelsgd/gms/products";
import { ISSUE_TIMES, productTitle } from "@barrelsgd/gms/products";
import { START_HOURS } from "@/lib/aviationmet/taf";
import { forecastsOf } from "@/lib/shift/duties";
import { inSeason } from "@/lib/shift/shift-status";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Grenada is UTC-4 all year (no daylight saving). */
const AST_OFFSET_HOURS = 4;
/** Hours before its validity that a routine TAF may go out, and should be out. */
const TAF_HOURS: Record<TafIssueTime, { due: number; from: number }> = {
  one_hour: { due: 1, from: 1 },
  two_hours: { due: 2, from: 2 },
  undecided: { due: 1, from: 2 },
};
const TAF_VALIDITY_HOURS = 24;
/** A deadline inside this window is "due now" and tinted. */
const DUE_SOON_MS = HOUR;
export const AERODROME = "TGPY";

/** Products the desk issues on a daily clock, from the product desk's own
 *  `ISSUE_TIMES` (local Grenada time). Outlooks are NHC's, not the desk's. */
const DESK_PRODUCTS: ProductKind[] = [
  "morning",
  "midday",
  "evening",
  "marine-forecast",
];

export interface Deadline {
  at: Date;
  /** Time label, in the zone the product is issued in. */
  clock: string;
  /** True when this is due within the hour. */
  dueSoon: boolean;
  id: string;
  /** Short status for the badge. */
  state: string;
  title: string;
}

const two = (value: number) => String(value).padStart(2, "0");

export function zuluClock(date: Date): string {
  return `${two(date.getUTCHours())}:${two(date.getUTCMinutes())}Z`;
}

export function astClock(date: Date): string {
  const local = new Date(date.getTime() - AST_OFFSET_HOURS * HOUR);
  return `${two(local.getUTCHours())}:${two(local.getUTCMinutes())} AST`;
}

/** "10:22Z · 06:22 AST" for the panel header. */
export function dualClock(date: Date): string {
  return `${zuluClock(date)} · ${astClock(date)}`;
}

function dayHour(date: Date): string {
  return `${two(date.getUTCDate())}${two(date.getUTCHours())}`;
}

/** The end of a period: midnight is hour 24 of the day before, as in the TAF itself. */
function endDayHour(date: Date): string {
  if (date.getUTCHours() !== 0) return dayHour(date);
  return `${two(new Date(date.getTime() - HOUR).getUTCDate())}24`;
}

/** "in 18 min" / "in 2 h 5 min" counted from `now`. */
export function dueIn(at: Date, now: Date): string {
  const minutes = Math.max(
    0,
    Math.ceil((at.getTime() - now.getTime()) / MINUTE)
  );
  if (minutes < 60) {
    return `Due in ${minutes} min`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `In ${hours} h` : `In ${hours} h ${rest} min`;
}

function utcMidnight(date: Date, dayOffset: number): number {
  return (
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) +
    dayOffset * 24 * HOUR
  );
}

function tafDeadlines(
  now: Date,
  issueTime: TafIssueTime,
  isOut: (validFrom: Date, due: Date) => boolean
): Deadline[] {
  const { due, from } = TAF_HOURS[issueTime];
  const out: Deadline[] = [];
  for (const dayOffset of [0, 1, 2]) {
    for (const startHour of START_HOURS) {
      const validFrom = new Date(
        utcMidnight(now, dayOffset) + startHour * HOUR
      );
      const validTo = new Date(validFrom.getTime() + TAF_VALIDITY_HOURS * HOUR);
      const at = new Date(validFrom.getTime() - due * HOUR);
      if (isOut(validFrom, at)) continue;
      out.push({
        at,
        clock: zuluClock(at),
        dueSoon: false,
        id: `taf-${at.toISOString()}`,
        state:
          from > due
            ? `From ${zuluClock(new Date(validFrom.getTime() - from * HOUR))}`
            : "Routine",
        title: `TAF ${AERODROME} ${dayHour(validFrom)}/${endDayHour(validTo)}`,
      });
    }
  }
  return out;
}

function metarDeadline(now: Date): Deadline {
  const at = new Date(Math.floor(now.getTime() / HOUR) * HOUR + HOUR);
  return {
    at,
    clock: zuluClock(at),
    dueSoon: false,
    id: `metar-${at.toISOString()}`,
    state: "Hourly",
    title: `METAR ${AERODROME}`,
  };
}

function productDeadlines(
  now: Date,
  duties: readonly ShiftDuty[] | null
): Deadline[] {
  const out: Deadline[] = [];
  const saved = duties && forecastsOf(duties);
  // Start a day back: a product issued at 20:00 AST or later falls on the
  // next UTC day, so between 00Z and its issue time it belongs to "yesterday".
  for (const dayOffset of [-1, 0, 1, 2]) {
    for (const kind of DESK_PRODUCTS) {
      const owed = saved
        ? saved.filter((duty) => duty.kind === kind)
        : (ISSUE_TIMES[kind] ?? []).map((time) => ({
            season: undefined,
            time,
          }));
      for (const { season, time } of owed) {
        const [hour = 0, minute = 0] = time.split(":").map(Number);
        const at = new Date(
          utcMidnight(now, dayOffset) +
            (hour + AST_OFFSET_HOURS) * HOUR +
            minute * MINUTE
        );
        if (!inSeason(season, at)) continue;
        out.push({
          at,
          clock: astClock(at),
          dueSoon: false,
          id: `${kind}-${at.toISOString()}`,
          state: "Scheduled",
          title: productTitle(kind),
        });
      }
    }
  }
  return out;
}

/**
 * The next `count` things the desk has to issue, soonest first: routine TAFs
 * (the same 00/06/12/18Z windows the TAF desk enforces), the hourly METAR and
 * the daily products at the times the office saved, or else at the product
 * desk's own issue times. Anything within
 * the hour is marked due. These are the desk's schedules, not issue records:
 * the page does not claim a draft was started or a product sent. Only a TAF that
 * `isOut` knows to be out already is left away.
 */
export function upcomingDeadlines(
  now: Date,
  count = 5,
  tafIssueTime: TafIssueTime = "two_hours",
  shiftDuties: readonly ShiftDuty[] | null = null,
  isOut: (validFrom: Date, due: Date) => boolean = () => false
): Deadline[] {
  return [
    ...tafDeadlines(now, tafIssueTime, isOut),
    metarDeadline(now),
    ...productDeadlines(now, shiftDuties),
  ]
    .filter((deadline) => deadline.at.getTime() >= now.getTime())
    .sort((a, b) => a.at.getTime() - b.at.getTime())
    .slice(0, count)
    .map((deadline) => {
      const dueSoon = deadline.at.getTime() - now.getTime() <= DUE_SOON_MS;
      return {
        ...deadline,
        dueSoon,
        state: dueSoon ? dueIn(deadline.at, now) : deadline.state,
      };
    });
}
