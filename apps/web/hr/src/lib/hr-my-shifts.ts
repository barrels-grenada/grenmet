import "server-only";
import { loadMyRoster } from "@/lib/hr-roster";
import type { ShiftsByDay } from "@/lib/my-shifts";
import {
  SHIFTS_AHEAD_DAYS,
  SHIFTS_BACK_DAYS,
  shiftsByDay,
} from "@/lib/my-shifts";
import { addDays } from "@/lib/roster-format";

/** The person's own shifts around `today`; null when the roster cannot be read. */
export async function loadMyShifts(
  accessToken: string,
  today: string
): Promise<ShiftsByDay | null> {
  const roster = await loadMyRoster(accessToken, {
    end: addDays(today, SHIFTS_AHEAD_DAYS),
    start: addDays(today, -SHIFTS_BACK_DAYS),
  });
  return roster.ok ? shiftsByDay(roster.value) : null;
}
