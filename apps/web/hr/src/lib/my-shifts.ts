import type { RosterCalendarEntry } from "@barrelsgd/api-client";

/** The person's own rostered shift code by day (YYYY-MM-DD). */
export type ShiftsByDay = Readonly<Record<string, string>>;

/** How far the forms look either side of today; the API allows 92 days in all. */
export const SHIFTS_BACK_DAYS = 30;
export const SHIFTS_AHEAD_DAYS = 60;

/**
 * The working shift of each day on the published roster. A day with a draft, a
 * day off or two different shifts is left out: the form then asks.
 */
export function shiftsByDay(
  entries: readonly RosterCalendarEntry[]
): ShiftsByDay {
  const codes = new Map<string, Set<string>>();
  for (const entry of entries) {
    if (entry.is_draft || entry.category !== "WORK") {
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
