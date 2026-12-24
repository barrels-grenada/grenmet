import type { RosterCalendarEntry } from "@barrelsgd/api-client";

/** The person's own rostered shifts between two days (YYYY-MM-DD), both read. */
export interface MyShifts {
  /** The shift code of each day that has exactly one. */
  byDay: Readonly<Record<string, string>>;
  end: string;
  start: string;
}

/** How far the forms look either side of today; the API allows 92 days in all. */
export const SHIFTS_BACK_DAYS = 30;
export const SHIFTS_AHEAD_DAYS = 60;

/**
 * The working shift of each day on the published roster. A day with a draft, a
 * day off, approved leave or two different shifts is left out: the form asks.
 */
export function shiftsByDay(
  entries: readonly RosterCalendarEntry[]
): MyShifts["byDay"] {
  const codes = new Map<string, Set<string>>();
  for (const entry of entries) {
    if (
      entry.is_draft ||
      entry.category !== "WORK" ||
      entry.availability === "LEAVE"
    ) {
      continue;
    }
    const day = codes.get(entry.assignment_date) ?? new Set<string>();
    codes.set(entry.assignment_date, day.add(entry.shift_code));
  }
  const shifts: Record<string, string> = {};
  for (const [day, found] of codes) {
    const [code] = found;
    if (code && found.size === 1) {
      shifts[day] = code;
    }
  }
  return shifts;
}
