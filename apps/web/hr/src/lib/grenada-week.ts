import { grenadaDay } from "@/lib/approval-time";

const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u;
const DAY_MS = 86_400_000;
/** Grenada keeps UTC-4 the whole year. */
const OFFSET = "-04:00";
const LOCAL = new Intl.DateTimeFormat("en-CA", {
  day: "2-digit",
  hour: "2-digit",
  hourCycle: "h23",
  minute: "2-digit",
  month: "2-digit",
  timeZone: "America/Grenada",
  year: "numeric",
});

export function today(): string {
  return grenadaDay(new Date().toISOString());
}

/** A real calendar day (`YYYY-MM-DD`), and nothing else. */
export function isDay(value: unknown): value is string {
  if (typeof value !== "string" || !DAY.test(value)) {
    return false;
  }
  const date = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

export function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/** Days from `from` to `to`, both counted. */
export function daysBetween(from: string, to: string): number {
  return (
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS +
    1
  );
}

/** Sunday to Saturday around a day, the week of the time sheets. */
export function weekOf(day: string): { from: string; to: string } {
  const from = addDays(day, -new Date(`${day}T00:00:00Z`).getUTCDay());
  return { from, to: addDays(from, 6) };
}

/** A moment as the value of a `datetime-local` field, in Grenada time. */
export function localField(moment: string | null | undefined): string {
  if (!moment) {
    return "";
  }
  const parts = Object.fromEntries(
    LOCAL.formatToParts(new Date(moment)).map(({ type, value }) => [
      type,
      value,
    ])
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** The moment that a `datetime-local` field names in Grenada, or null. */
export function fieldMoment(value: string): string | null {
  return LOCAL_TIME.test(value) &&
    !Number.isNaN(Date.parse(`${value}:00${OFFSET}`))
    ? `${value}:00${OFFSET}`
    : null;
}
