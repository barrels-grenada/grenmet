const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/u;

/** Grenada is UTC-4 all year (no daylight saving). */
const OFFSET_HOURS = 4;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Today's date in Grenada as YYYY-MM-DD. */
export function grenadaToday(now: Date = new Date()): string {
  return new Date(now.getTime() - OFFSET_HOURS * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
}

/** Where a real YYYY-MM-DD day the API can read starts in Grenada, or null. */
function dayStart(date: string): number | null {
  // The API reads the years 1 to 9999.
  if (!DATE_SHAPE.test(date) || date.startsWith("0000")) return null;
  const start = Date.parse(`${date}T0${OFFSET_HOURS}:00:00.000Z`);
  if (!Number.isFinite(start)) return null;
  // Reject rolled-over dates such as 2026-02-31.
  return new Date(start).toISOString().slice(0, 10) === date ? start : null;
}

/** Whether the text is a real date, as YYYY-MM-DD, that the API can read. */
export function isDay(date: string): boolean {
  return dayStart(date) !== null;
}

/**
 * The instants bounding a Grenada calendar day (`from` inclusive, `to`
 * exclusive), or null for anything that is not a day, or whose end the API
 * cannot read.
 */
export function dayWindow(date: string): { from: string; to: string } | null {
  const start = dayStart(date);
  if (start === null) return null;
  const to = new Date(start + DAY_MS).toISOString();
  // The day after 9999-12-31 is written "+010000-…", which the API refuses.
  if (to.startsWith("+")) return null;
  return { from: new Date(start).toISOString(), to };
}

/**
 * A moment as a `datetime-local` value in Grenada. `roundUp` gives the next
 * whole minute, so an end time never falls before what was just done.
 */
export function toLocalInput(moment: Date, roundUp = false): string {
  const minute = 60 * 1000;
  const rounded = roundUp
    ? Math.ceil(moment.getTime() / minute) * minute
    : moment.getTime();
  return new Date(rounded - OFFSET_HOURS * 60 * minute)
    .toISOString()
    .slice(0, 16);
}
