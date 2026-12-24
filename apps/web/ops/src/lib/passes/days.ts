/** Calendar days (`YYYY-MM-DD`), counted as FastAPI counts them. */

/** FastAPI's longest time for a level that nobody changed. */
export const MOST_MONTHS = 24;

const DAY_MS = 24 * 60 * 60 * 1000;
const write = (day: Date) => day.toISOString().slice(0, 10);

export const nextDay = (day: string) =>
  write(new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS));

/** The same day some months later, or the last day of a shorter month. */
export function lastDay(day: string, months: number): string {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  const longest = new Date(Date.UTC(year, month + months, 0)).getUTCDate();
  return write(
    new Date(Date.UTC(year, month - 1 + months, Math.min(date, longest)))
  );
}
