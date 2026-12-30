// What the old observations page works out by itself. The screens are old-*.tsx.
import type { OldHour, SheetReport } from "@barrelsgd/api-client";
import { FIELD_LABELS } from "./eregister-layout";
import type { WorkbookColumn } from "./eregister-month";
import { WORKBOOK_COLUMNS } from "./eregister-month";
import { isSynopRefusal } from "./eregister-refusal";

const HOUR_MS = 3_600_000;
const LOCAL_OFFSET_HOURS = 4;
/** The API refuses a younger hour: it belongs in the daily register. */
const MIN_AGE_DAYS = 7;
export const FIRST_OLD_DAY = "1984-01-01";
/** The day and the hour have columns of their own in front. */
const TIME_KEYS: ReadonlySet<string> = new Set(["day", "time_utc"]);
const DATE = /^\d{4}-\d{2}-\d{2}$/u;

/** The last whole UTC day that is old enough. */
export function lastOldDay(now: Date = new Date()): string {
  return new Date(now.getTime() - (MIN_AGE_DAYS + 1) * 24 * HOUR_MS)
    .toISOString()
    .slice(0, 10);
}

/** The UTC time of a chosen day and hour, or null while the day is not complete. */
export function oldHourAt(day: string, hour: string): Date | null {
  if (!DATE.test(day)) return null;
  const at = new Date(`${day}T${hour}:00:00Z`);
  return Number.isNaN(at.getTime()) || !at.toISOString().startsWith(day)
    ? null
    : at;
}

export const nextHour = (at: Date) => new Date(at.getTime() + HOUR_MS);

const stamp = (at: Date) => at.toISOString().slice(0, 16).replace("T", " ");

export const utcText = (iso: string | Date) => `${stamp(new Date(iso))} UTC`;

/** Grenada is UTC-4 all year. */
export const localText = (iso: string | Date) =>
  stamp(new Date(new Date(iso).getTime() - LOCAL_OFFSET_HOURS * HOUR_MS));

const plural = (count: number) => `${count} ${count === 1 ? "hour" : "hours"}`;
export const hoursText = plural;

/** Why the API refused, in its own words when it gave any. */
export function refusalText(
  error: unknown,
  status: number | undefined,
  fallback: string
): string {
  if (isSynopRefusal(error)) return error.detail.message;
  if (error && typeof error === "object" && "detail" in error) {
    const { detail } = error as { detail: unknown };
    if (typeof detail === "string") return detail;
  }
  if (status === 403) return "Your account does not have access to this.";
  return fallback;
}

/** The register's own columns, then whatever else the hours hold: all is stored. */
export function filledColumns(hours: readonly OldHour[]): WorkbookColumn[] {
  const known = new Set([
    ...TIME_KEYS,
    ...WORKBOOK_COLUMNS.flatMap((column) => column.keys),
  ]);
  const others = new Set(
    hours
      .flatMap((hour) => Object.keys(hour.workbook))
      .filter((key) => !known.has(key))
  );
  return [
    ...WORKBOOK_COLUMNS,
    ...[...others].map((key) => ({
      code: "",
      keys: [key],
      label: FIELD_LABELS[key] ?? (key === "notes" ? "Notes" : key),
    })),
  ].filter(
    (column) =>
      !column.keys.some((key) => TIME_KEYS.has(key)) &&
      hours.some((hour) => cellOf(hour, column) !== "")
  );
}

/** What the register worked out itself in a cell, and what was entered there. */
export function calculatedText(
  hour: OldHour,
  column: WorkbookColumn
): string | null {
  const found = hour.calculated.filter((value) =>
    column.keys.includes(value.field)
  );
  if (found.length === 0) return null;
  const entered = found.map((value) => value.entered ?? "").join("");
  return entered ? `calculated, entered: ${entered}` : "calculated";
}

export function cellOf(hour: OldHour, column: WorkbookColumn): string {
  const values: Record<string, string | null | undefined> = {
    ...hour.workbook,
  };
  return column.keys.map((key) => values[key] ?? "").join("");
}

/** What a correction would change, one line for each value. */
export function changeLines(hour: OldHour): string[] {
  return (hour.correction?.changes ?? []).map(
    ({ after, before, field }) =>
      `${FIELD_LABELS[field] ?? (field === "notes" ? "Notes" : field)}: ${before ?? "empty"} becomes ${after ?? "empty"}`
  );
}

/** Where an hour came from, for the person who approves it. */
export function originText(hour: OldHour): string {
  if (hour.correction) return "Correction";
  if (hour.origin === "typed") return "Typed";
  return `${hour.file_name ?? "Uploaded file"}, row ${hour.sheet_row ?? "?"}`;
}

export interface SheetCounts {
  inRegister: number;
  notObserved: number;
  problems: number;
  ready: number;
  waiting: number;
  withoutRow: number;
}

export function sheetCounts(report: SheetReport): SheetCounts {
  const count = (...statuses: string[]) =>
    report.hours.filter((hour) => statuses.includes(hour.status)).length;
  return {
    inRegister: count("in_register"),
    notObserved: count("not_observed"),
    problems: count("problem", "unreadable"),
    ready: report.ready,
    waiting: count("waiting"),
    withoutRow: report.gaps.reduce((sum, gap) => sum + gap.hours, 0),
  };
}
