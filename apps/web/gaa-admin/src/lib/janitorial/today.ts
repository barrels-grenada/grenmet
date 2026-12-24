// Pure views over the shift overview (`/api/v1/janitorial/buildings/{id}/shift-overview`)
// for the supervisor's Today pages. The API decides how an area stands; nothing
// here works out late or missed. Kept React-free so it is unit-testable.

import type {
  JanitorialOverviewArea,
  JanitorialOverviewPerson,
  JanitorialOverviewVisit,
  JanitorialShiftBoard,
  JanitorialShiftOverview,
  JanitorialShiftPattern,
} from "@barrelsgd/api-client";
import type { Route } from "next";
import { clockTime } from "./problems";
import { addDays, dayLabel, grenadaToday } from "./week";

export type AreaStatus = JanitorialOverviewArea["status"];

/** The word beside each sign; the same facts are never told by colour alone. */
export const STATUS_LABELS: Record<AreaStatus, string> = {
  done: "Done",
  due: "Not yet",
  late: "Late",
  missed: "Missed",
  not_planned: "No cleaner set",
  under_way: "Under way",
  unfinished: "Not finished",
  unknown: "Not known",
};

export type ShiftPhase = "ended" | "next" | "now";

/** One shift on one date, with its times in the airports' zone. */
export interface ShiftRun {
  endsAt: string;
  name: string;
  patternId: number;
  phase: ShiftPhase;
  startsAt: string;
  /** The date the shift begins on; a night shift keeps it past midnight. */
  workDate: string;
}

// Grenada is four hours behind UTC all year.
const OFFSET = "-04:00";

export function shiftRun(
  pattern: Pick<JanitorialShiftPattern, "endsAt" | "id" | "name" | "startsAt">,
  workDate: string,
  now: string
): ShiftRun {
  const lastDay =
    pattern.endsAt <= pattern.startsAt ? addDays(workDate, 1) : workDate;
  const startsAt = new Date(`${workDate}T${pattern.startsAt}:00${OFFSET}`);
  const endsAt = new Date(`${lastDay}T${pattern.endsAt}:00${OFFSET}`);
  const time = new Date(now).getTime();
  let phase: ShiftPhase = "now";
  if (endsAt.getTime() <= time) phase = "ended";
  else if (startsAt.getTime() > time) phase = "next";
  return {
    endsAt: endsAt.toISOString(),
    name: pattern.name,
    patternId: pattern.id,
    phase,
    startsAt: startsAt.toISOString(),
    workDate,
  };
}

/** The shift patterns of an airport, and who is planned on them around today. */
export type ShiftPlan = Pick<JanitorialShiftBoard, "assignments" | "patterns">;

/**
 * The shifts a supervisor asks about: the one that ended last, those that run
 * now and the one that starts next, in order of time. A retired pattern counts on
 * the dates somebody is still planned on it: that work goes on.
 */
export function shiftsAround(
  { assignments, patterns }: ShiftPlan,
  now: string
): ShiftRun[] {
  const today = grenadaToday(new Date(now));
  const planned = new Set(
    assignments
      .filter((row) => row.status === "scheduled")
      .map((row) => `${row.shiftPatternId} ${row.workDate}`)
  );
  const runs = patterns
    .flatMap((pattern) =>
      [-2, -1, 0, 1]
        .map((days) => addDays(today, days))
        .filter(
          (date) => pattern.active || planned.has(`${pattern.id} ${date}`)
        )
        .map((date) => shiftRun(pattern, date, now))
    )
    .sort(
      (a, b) =>
        a.startsAt.localeCompare(b.startsAt) ||
        a.endsAt.localeCompare(b.endsAt) ||
        a.patternId - b.patternId
    );
  const lastEnd = runs
    .filter((run) => run.phase === "ended")
    .map((run) => run.endsAt)
    .sort()
    .at(-1);
  const nextStart = runs.find((run) => run.phase === "next")?.startsAt;
  return runs.filter(
    (run) =>
      run.phase === "now" ||
      (run.phase === "ended" && run.endsAt === lastEnd) ||
      (run.phase === "next" && run.startsAt === nextStart)
  );
}

/** "9:12 am" today, "yesterday 9:12 am", "tomorrow 6:00 am", else with the day. */
export function when(iso: string, now: string): string {
  const day = grenadaToday(new Date(iso));
  const today = grenadaToday(new Date(now));
  if (day === today) return clockTime(iso);
  if (day === addDays(today, -1)) return `yesterday ${clockTime(iso)}`;
  if (day === addDays(today, 1)) return `tomorrow ${clockTime(iso)}`;
  return `${dayLabel(day)}, ${clockTime(iso)}`;
}

/** e.g. "ended 6:00 am", "now until 2:00 pm", "from 2:00 pm". */
export function shiftTiming(run: ShiftRun, now: string): string {
  if (run.phase === "ended") return `ended ${when(run.endsAt, now)}`;
  if (run.phase === "now") return `now until ${when(run.endsAt, now)}`;
  return `from ${when(run.startsAt, now)}`;
}

export function buildingHref(
  buildingId: number,
  run?: Pick<ShiftRun, "patternId" | "workDate">
): Route {
  const query = run
    ? `?${new URLSearchParams({ date: run.workDate, shift: String(run.patternId) })}`
    : "";
  return `/janitor/today/${buildingId}${query}` as Route;
}

/**
 * One area on one shift. The shift is always named: two can run at once, and the
 * one that runs now is another one when the link is opened later.
 */
export function areaHref(
  areaId: number,
  run: Pick<ShiftRun, "patternId" | "workDate">
): Route {
  return `/janitor/areas/${areaId}?${new URLSearchParams({ date: run.workDate, shift: String(run.patternId) })}` as Route;
}

const HOUR = 60;
const DAY = 24 * HOUR;

/** e.g. "every 30 minutes", "every hour", "once a day"; null without a plan. */
export function rhythmText(minutes: number | null): string | null {
  if (minutes === null) return null;
  if (minutes === DAY) return "once a day";
  if (minutes % DAY === 0) return `every ${minutes / DAY} days`;
  if (minutes === HOUR) return "every hour";
  if (minutes % HOUR === 0) return `every ${minutes / HOUR} hours`;
  return `every ${minutes} minutes`;
}

export function lateBy(minutes: number): string {
  if (minutes < HOUR) return `${minutes} min`;
  const rest = minutes % HOUR;
  const hours = `${Math.floor(minutes / HOUR)} h`;
  return rest === 0 ? hours : `${hours} ${rest} min`;
}

/**
 * When somebody was at the area. A scan without signal arrives later, so for
 * that one the time on the label counts, not the time it arrived.
 */
export function visitTime(
  visit: Pick<JanitorialOverviewVisit, "scannedAt" | "startedAt">
): string {
  return visit.scannedAt ?? visit.startedAt;
}

/** The last finished visit: when it was done, by whom, and if it came late. */
function lastDone(area: JanitorialOverviewArea) {
  return area.visits
    .flatMap((visit) =>
      visit.completedAt
        ? [
            {
              at: visit.scannedAt ?? visit.completedAt,
              late: visit.scannedAt !== null,
              name: personName(visit),
            },
          ]
        : []
    )
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .at(-1);
}

/** What is known about the area on this shift, in one line. */
export function areaFacts(area: JanitorialOverviewArea, now: string): string {
  const facts: (string | null)[] = [];
  const done = lastDone(area);
  const doneBy = done
    ? `${when(done.at, now)} by ${done.name}${done.late ? " (sent late)" : ""}`
    : null;
  const open = area.visits.findLast((visit) => visit.completedAt === null);
  switch (area.status) {
    case "done":
      facts.push(
        doneBy,
        area.dueAt ? `next due ${when(area.dueAt, now)}` : null
      );
      break;
    case "due":
      facts.push(
        area.dueAt ? `due ${when(area.dueAt, now)}` : null,
        rhythmText(area.rhythmMinutes),
        doneBy && `last done ${doneBy}`
      );
      break;
    case "late":
    case "unknown":
      facts.push(
        rhythmText(area.rhythmMinutes),
        doneBy ? `last done ${doneBy}` : "not done on this shift yet"
      );
      break;
    case "missed":
      facts.push("no visit on this shift");
      break;
    case "not_planned":
      facts.push("nobody is set for this area on this shift");
      break;
    case "under_way":
      facts.push(
        open ? `${personName(open)} since ${when(visitTime(open), now)}` : null,
        done ? `last done ${when(done.at, now)}` : null
      );
      break;
    case "unfinished":
      facts.push(
        open
          ? `started ${when(visitTime(open), now)} by ${personName(open)}`
          : null,
        "not marked as done"
      );
      break;
    default:
      area.status satisfies never;
  }
  return capital(facts.filter((fact) => fact !== null).join(", "));
}

export function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** How long a visit took, its photos, or why that is not known. */
export function visitFacts(
  visit: JanitorialOverviewVisit,
  status: AreaStatus,
  now: string
): string {
  const facts: string[] = [];
  if (visit.scannedAt) {
    facts.push(`sent late, arrived ${when(visit.startedAt, now)}`);
  }
  if (!visit.completedAt) {
    facts.push(status === "under_way" ? "under way" : "not marked as done");
  } else if (!visit.scannedAt) {
    facts.push(
      lasted(Date.parse(visit.completedAt) - Date.parse(visit.startedAt))
    );
  }
  if (visit.photos > 0) facts.push(countOf(visit.photos, "photo", "photos"));
  return capital(facts.join(", "));
}

function lasted(milliseconds: number): string {
  const minutes = Math.floor(milliseconds / 60_000);
  return minutes < 1
    ? "less than a minute"
    : countOf(minutes, "minute", "minutes");
}

/** Areas somebody is set for; the others have no plan to measure against. */
export function plannedAreas(overview: JanitorialShiftOverview): number {
  return overview.areas.length - overview.counts.notPlanned;
}

/** Nobody is set for any area of the building, and nobody came either. */
export function hasNoCleaner(overview: JanitorialShiftOverview): boolean {
  return (
    overview.areas.length > 0 &&
    overview.cleanersRostered === 0 &&
    plannedAreas(overview) === 0
  );
}

const ORDER: AreaStatus[] = [
  "late",
  "missed",
  "unfinished",
  "unknown",
  "under_way",
  "due",
  "done",
  "not_planned",
];

/** What needs a walk first: the longest late, then missed, then the rest. */
export function byUrgency(
  a: JanitorialOverviewArea,
  b: JanitorialOverviewArea
): number {
  return (
    ORDER.indexOf(a.status) - ORDER.indexOf(b.status) ||
    (b.minutesLate ?? 0) - (a.minutesLate ?? 0)
  );
}

/** Everybody set for the shift in this building, once each. */
export function cleanersOf(
  overview: Pick<JanitorialShiftOverview, "areas">
): JanitorialOverviewPerson[] {
  const people = new Map<string, JanitorialOverviewPerson>();
  for (const area of overview.areas) {
    for (const person of area.assigned) people.set(person.staffId, person);
  }
  // Without an account there is no name; those come last.
  return [...people.values()].sort(
    (a, b) =>
      Number(!a.name) - Number(!b.name) ||
      personName(a).localeCompare(personName(b))
  );
}

export function personName(
  person: Pick<JanitorialOverviewPerson, "name">
): string {
  return person.name?.trim() || "a cleaner without an account";
}

/** "Washroom 2, Gate lounge and 3 more". */
export function shortList(names: string[], shown = 3): string {
  if (names.length <= shown) return names.join(", ");
  return `${names.slice(0, shown).join(", ")} and ${names.length - shown} more`;
}

export function countOf(count: number, one: string, more: string): string {
  return `${count} ${count === 1 ? one : more}`;
}

/** e.g. "Tuesday 12 January, 9:48 am". */
export function dateLine(now: string): string {
  const day = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    timeZone: "America/Grenada",
    weekday: "long",
  })
    .format(new Date(now))
    .replace(",", "");
  return `${day}, ${clockTime(now)}`;
}

const ISO_DATE = /^20\d{2}-\d{2}-\d{2}$/u;

/** 31 February has the right form and is no day. */
function isDay(date: string): boolean {
  return !Number.isNaN(Date.parse(date)) && addDays(date, 0) === date;
}

/**
 * The shift the URL names, or else the one that runs now, the next, or the last.
 * A link from an earlier day keeps showing that day.
 */
export function chosenRun(
  patterns: JanitorialShiftPattern[],
  runs: ShiftRun[],
  params: Record<string, string | string[] | undefined>,
  now: string
): ShiftRun | undefined {
  const { date, shift } = params;
  const pattern = patterns.find((value) => String(value.id) === shift);
  if (
    pattern &&
    typeof date === "string" &&
    ISO_DATE.test(date) &&
    isDay(date)
  ) {
    return shiftRun(pattern, date, now);
  }
  return (
    runs.find((run) => run.phase === "now") ??
    runs.find((run) => run.phase === "next") ??
    runs.at(-1)
  );
}
