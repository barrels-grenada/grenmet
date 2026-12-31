// The time this app works with. Two rules (docs/design/bus.md):
// - Times are Grenada time, whatever time zone the phone is set to. Grenada is
//   UTC-4 all year, with no daylight saving.
// - A phone clock can be wrong. Every answer that carries the server's time
//   corrects it, so "3 minutes early" is judged by the real time.

const GRENADA_OFFSET_MS = 4 * 60 * 60 * 1000;
export const MINUTE_MS = 60_000;
export const DAY_MS = 24 * 60 * MINUTE_MS;
/** Below this the difference is the time the answer took, not a wrong clock. */
const CLOCK_TOLERANCE_MS = 90_000;
/** From here the difference would confuse a person who looks at the phone's clock. */
const CLOCK_WARNING_MS = 5 * MINUTE_MS;

const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

let offsetMs = 0;

/** Corrects the clock with a time the server just gave. */
export function noteServerTime(iso: string, phoneNow = Date.now()): void {
  const server = Date.parse(iso);
  if (Number.isNaN(server)) {
    return;
  }
  const difference = server - phoneNow;
  offsetMs = Math.abs(difference) < CLOCK_TOLERANCE_MS ? 0 : difference;
}

/** The time now, corrected when the server has shown the phone to be wrong. */
export function timeNow(): Date {
  return new Date(Date.now() + offsetMs);
}

/** A sentence when the phone's own clock is clearly wrong, else null. */
export function clockWarning(): string | null {
  return Math.abs(offsetMs) >= CLOCK_WARNING_MS
    ? "This phone's clock is wrong. The times in this app are right."
    : null;
}

function local(moment: Date): Date {
  return new Date(moment.getTime() - GRENADA_OFFSET_MS);
}

/** Grenada's calendar day of a moment, as YYYY-MM-DD. */
export function dayOf(moment: Date): string {
  return local(moment).toISOString().slice(0, 10);
}

export function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/** The moment "HH:MM" after midnight of a Grenada day; hours may pass 24. */
export function momentOn(day: string, serviceTime: string): Date {
  const [hours, minutes] = serviceTime.split(":").map(Number);
  return new Date(
    Date.parse(`${day}T00:00:00Z`) +
      GRENADA_OFFSET_MS +
      ((hours ?? 0) * 60 + (minutes ?? 0)) * MINUTE_MS
  );
}

/** A time as the big figure shows it: "4:38" and "am". */
export function timeParts(moment: Date): { clock: string; half: string } {
  const at = local(moment);
  const hours = at.getUTCHours();
  const minutes = String(at.getUTCMinutes()).padStart(2, "0");
  return {
    clock: `${hours % 12 === 0 ? 12 : hours % 12}:${minutes}`,
    half: hours < 12 ? "am" : "pm",
  };
}

/** "4:38 am", kept on one line. */
export function timeText(moment: Date | string): string {
  const { clock, half } = timeParts(new Date(moment));
  return `${clock}\u00A0${half}`;
}

/** "Tuesday 12 January" for a YYYY-MM-DD day. */
export function dayText(day: string): string {
  const at = new Date(`${day}T00:00:00Z`);
  return `${WEEKDAYS[at.getUTCDay()]} ${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]}`;
}

export function isSunday(day: string): boolean {
  return new Date(`${day}T00:00:00Z`).getUTCDay() === 0;
}

/** Index 0 (Monday) to 6 (Sunday). */
export function weekdayIndex(day: string): number {
  return (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
}

/** When something was saved: "today at 3:10 am", "yesterday at 6:10 pm". */
export function savedText(savedAt: string, now: Date): string {
  const moment = new Date(savedAt);
  const day = dayOf(moment);
  const today = dayOf(now);
  if (day === today) {
    return `today at ${timeText(moment)}`;
  }
  if (day === addDays(today, -1)) {
    return `yesterday at ${timeText(moment)}`;
  }
  return `on ${dayText(day)} at ${timeText(moment)}`;
}

/** Whole minutes from `from` to `to`, never less than 0. */
export function minutesBetween(from: Date | string, to: Date | string): number {
  return Math.max(
    0,
    Math.ceil((new Date(to).getTime() - new Date(from).getTime()) / MINUTE_MS)
  );
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}
