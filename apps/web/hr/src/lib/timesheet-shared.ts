import type { TimesheetPrefillEntry } from "@barrelsgd/api-client";
import { daysBetween, isDay } from "@/lib/grenada-week";

/** The longest period of one time sheet, in days. */
export const PERIOD_MAX = 31;
export const REMARKS_MAX = 500;
/** More lines than this never fit the paper form. */
export const ROWS_MAX = 40;

const HOURS = /^\d{1,2}(\.\d{1,2})?$/u;

/** One day of the time sheet as the form holds it. */
export interface TimesheetLine {
  breakHours: string;
  date: string;
  remarks: string;
  worked: string;
}

/** A published shift with what is already known about that day. */
export interface PlannedLine extends TimesheetLine {
  planned: string;
  shift: string;
}

const REMARK: Record<string, string> = {
  ABSENT: "Approved absence",
  LEAVE: "Approved leave",
  PARTIAL_ABSENCE: "Part-day absence",
};

function plain(hours: number | string): string {
  return String(Number(hours));
}

/**
 * A published shift as a line of the form. Worked hours start at the planned ones, or
 * at zero on approved leave or absence; the person changes them to what was worked.
 */
export function plannedLine(entry: TimesheetPrefillEntry): PlannedLine {
  const availability = entry.availability ?? "SCHEDULED";
  const away = availability === "LEAVE" || availability === "ABSENT";
  const holiday = entry.holiday_name
    ? `Public holiday: ${entry.holiday_name}${entry.holiday_provisional ? " (not confirmed by HR yet)" : ""}`
    : "";
  return {
    breakHours: "0",
    date: entry.entry_date,
    planned: plain(entry.roster_hours),
    remarks: [REMARK[availability], holiday].filter(Boolean).join(", "),
    shift: entry.shift_code,
    worked: away ? "0" : plain(entry.roster_hours),
  };
}

/** What is wrong with a period, or null. */
export function periodProblem(from: string, to: string): string | null {
  if (!(isDay(from) && isDay(to))) {
    return "Choose the first and the last day.";
  }
  const days = daysBetween(from, to);
  if (days < 1) {
    return "The last day is before the first day.";
  }
  return days > PERIOD_MAX
    ? `One time sheet covers at most ${PERIOD_MAX} days.`
    : null;
}

/** The months (`YYYY-MM`) that a period touches; two at most. */
export function monthsOf(from: string, to: string): string[] {
  return [...new Set([from.slice(0, 7), to.slice(0, 7)])];
}

function hours(value: string): number | null {
  const typed = value.trim().replace(",", ".") || "0";
  const number = Number(typed);
  return HOURS.test(typed) && number <= 24 ? number : null;
}

export interface CheckedLine {
  breakHours: string;
  date: string;
  remarks: string;
  worked: string;
}

/** The lines ready to be sent, or the first thing that is wrong, with its day. */
export function checkLines(
  lines: readonly TimesheetLine[],
  period: { from: string; to: string }
): { ok: true; lines: CheckedLine[] } | { ok: false; problem: string } {
  const seen = new Set<string>();
  const checked: CheckedLine[] = [];
  for (const line of lines) {
    const fault = (words: string) =>
      ({ ok: false, problem: `${line.date || "A day"}: ${words}` }) as const;
    if (!isDay(line.date)) {
      return fault("choose the date.");
    }
    if (line.date < period.from || line.date > period.to) {
      return fault("this day is outside the time sheet.");
    }
    if (seen.has(line.date)) {
      return fault("this day is on the time sheet twice.");
    }
    seen.add(line.date);
    const worked = hours(line.worked);
    const rest = hours(line.breakHours);
    if (worked === null || rest === null) {
      return fault("give hours from 0 to 24, such as 8 or 7.5.");
    }
    if (rest > worked) {
      return fault("the break is longer than the hours.");
    }
    if (line.remarks.length > REMARKS_MAX) {
      return fault(`keep the remarks to ${REMARKS_MAX} characters.`);
    }
    checked.push({
      breakHours: String(rest),
      date: line.date,
      remarks: line.remarks,
      worked: String(worked),
    });
  }
  return checked.length > 0
    ? { ok: true, lines: checked }
    : { ok: false, problem: "Add at least one day." };
}
