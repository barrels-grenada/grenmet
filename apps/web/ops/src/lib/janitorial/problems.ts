// Pure views over the FastAPI problem reports (`/api/v1/janitorial/problems`)
// for the supervisor's Problems page. Kept React-free so they are unit-testable.

import type {
  JanitorialBuilding,
  JanitorialStaffMember,
  SupervisorProblem,
} from "@barrelsgd/api-client";
import type { Route } from "next";
import { addDays, dayLabel, grenadaToday } from "./week";

/** The words the cleaner chose from in the Janitor app. */
export const PROBLEM_LABELS: Record<SupervisorProblem["category"], string> = {
  broken_fixture: "Something broken",
  odour: "Bad smell",
  other: "Something else",
  pests: "Pests",
  safety_hazard: "Safety hazard",
  spill: "Spill or mess",
  supplies_empty: "Supplies empty",
};

export type ProblemStatus = SupervisorProblem["status"];

/** The requested list; new reports unless the URL asks for the sorted ones. */
export function problemStatusParam(
  value: string | string[] | undefined
): ProblemStatus {
  return value === "resolved" ? "resolved" : "open";
}

export const SORTED_PER_PAGE = 50;
/** The most reports the API returns in one list. */
export const OPEN_PROBLEMS_LIMIT = 200;
/** One less than the API gives, so asking for one more tells of an older page. */
export const OPEN_PER_PAGE = OPEN_PROBLEMS_LIMIT - 1;
// The API refuses an offset above 100,000.
const LAST_OFFSET = 100_000;

/** A page the API can serve; 1 when the URL has none or a wrong one. */
export function pageParam(
  value: string | string[] | undefined,
  perPage: number
): number {
  const page = typeof value === "string" ? Number(value) : 1;
  return Number.isInteger(page) &&
    page > 0 &&
    (page - 1) * perPage <= LAST_OFFSET
    ? page
    : 1;
}

/** The Problems page as a link; the defaults stay out of the URL. */
export function problemsHref({
  page = 1,
  problem,
  status,
}: {
  page?: number;
  problem?: string;
  status: ProblemStatus;
}): Route {
  const params = new URLSearchParams();
  if (status === "resolved") params.set("status", status);
  if (page > 1) params.set("page", String(page));
  if (problem) params.set("problem", problem);
  const query = params.toString();
  return (query ? `/janitor/problems?${query}` : "/janitor/problems") as Route;
}

/** A full list may go on, so it is taken as a part. */
export function isPartial(problems: readonly unknown[]): boolean {
  return problems.length >= OPEN_PROBLEMS_LIMIT;
}

/** A part of the list never claims an exact number. */
export function problemCount(count: number, partial: boolean): string {
  return partial ? `${count} or more` : String(count);
}

/** Open reports nobody has taken on yet. */
export function newProblems<T extends SupervisorProblem>(problems: T[]): T[] {
  return problems.filter((problem) => !isHandled(problem));
}

export function isHandled(
  problem: Pick<SupervisorProblem, "handledSince" | "status">
): boolean {
  return problem.status === "open" && Boolean(problem.handledSince);
}

/** The same time inside a sentence: "Sorted yesterday, 9:34 am". */
export function timeInText(iso: string, now: string): string {
  return problemTime(iso, now).replace("Yesterday", "yesterday");
}

/**
 * A report that waited for signal: when it was made, e.g. "seen at 10:40 am".
 * `reportedAt` is when it arrived. Null for a report that came at once.
 */
export function seenAt(
  problem: Pick<SupervisorProblem, "scannedAt">,
  now: string
): string | null {
  if (!problem.scannedAt) return null;
  const time = timeInText(problem.scannedAt, now);
  return time === clockTime(problem.scannedAt)
    ? `seen at ${time}`
    : `seen ${time}`;
}

const HOUR_MINUTES = 60;

/** How long somebody has had it, e.g. "1 h 29 min"; the time shows what got stuck. */
export function handledFor(since: string, now: string): string {
  const minutes = Math.max(
    0,
    Math.floor((new Date(now).getTime() - new Date(since).getTime()) / 60_000)
  );
  if (minutes < HOUR_MINUTES) return `${minutes} min`;
  const hours = Math.floor(minutes / HOUR_MINUTES);
  if (hours >= 48) return `${Math.floor(hours / 24)} days`;
  return `${hours} h ${minutes % HOUR_MINUTES} min`;
}

/** A report with the names a supervisor knows it by. */
export interface ProblemView extends SupervisorProblem {
  buildingName: string;
  reporter: string;
}

export function reporterName(
  problem: SupervisorProblem,
  staff: Pick<JanitorialStaffMember, "email" | "id" | "name">[]
): string {
  if (problem.source === "public") return "a visitor";
  const member = staff.find((value) => value.id === problem.reporterStaffId);
  return member?.name ?? member?.email ?? "a cleaner";
}

/** Adds building and reporter, so the browser gets no staff list. */
export function toProblemViews(
  problems: SupervisorProblem[],
  buildings: Pick<JanitorialBuilding, "id" | "name">[],
  staff: Pick<JanitorialStaffMember, "email" | "id" | "name">[]
): ProblemView[] {
  return problems.map((problem) => ({
    ...problem,
    buildingName:
      buildings.find((building) => building.id === problem.buildingId)?.name ??
      "Unknown building",
    reporter: reporterName(problem, staff),
  }));
}

const CLOCK = new Intl.DateTimeFormat("en-GB", {
  hour: "numeric",
  hour12: true,
  minute: "2-digit",
  timeZone: "America/Grenada",
});

/** Grenada time, e.g. "9:12 am"; the space does not break. */
export function clockTime(iso: string): string {
  const parts = CLOCK.formatToParts(new Date(iso));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((value) => value.type === type)?.value ?? "";
  return `${part("hour")}:${part("minute")}\u00A0${part("dayPeriod").toLowerCase()}`;
}

/** "9:12 am" today, "Yesterday, 9:12 am", else "Tue 12 Jan, 9:12 am". */
export function problemTime(iso: string, now: string): string {
  const day = grenadaToday(new Date(iso));
  const today = grenadaToday(new Date(now));
  if (day === today) return clockTime(iso);
  if (day === addDays(today, -1)) return `Yesterday, ${clockTime(iso)}`;
  const year =
    day.slice(0, 4) === today.slice(0, 4) ? "" : ` ${day.slice(0, 4)}`;
  return `${dayLabel(day)}${year}, ${clockTime(iso)}`;
}

export function photoCount(problem: SupervisorProblem): string | null {
  const count = problem.photos.length;
  if (count === 0) return null;
  return count === 1 ? "1 photo" : `${count} photos`;
}
