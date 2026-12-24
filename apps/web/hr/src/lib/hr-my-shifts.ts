import "server-only";
import { loadMyRoster } from "@/lib/hr-roster";
import type { MyShifts } from "@/lib/my-shifts";
import {
  SHIFTS_AHEAD_DAYS,
  SHIFTS_BACK_DAYS,
  shiftsByDay,
} from "@/lib/my-shifts";
import { addDays } from "@/lib/roster-format";

/** Filling a field is a help: a slow roster never holds up the form. */
const WAIT_MS = 2000;

/** The person's own shifts around `today`; null when the roster cannot be read. */
export async function loadMyShifts(
  accessToken: string,
  today: string
): Promise<MyShifts | null> {
  const start = addDays(today, -SHIFTS_BACK_DAYS);
  const end = addDays(today, SHIFTS_AHEAD_DAYS);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), WAIT_MS);
  });
  const roster = await Promise.race([
    loadMyRoster(accessToken, { end, start }),
    late,
  ]);
  clearTimeout(timer);
  return roster?.ok ? { byDay: shiftsByDay(roster.value), end, start } : null;
}
