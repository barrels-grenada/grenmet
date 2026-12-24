/** The longest window the roster calendar route accepts, in days. */
export const MAX_WINDOW_DAYS = 92;

const DAY_MS = 86_400_000;

function toUtc(isoDate: string): Date {
  return new Date(`${isoDate}T00:00:00Z`);
}

function toIso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Calendar arithmetic in UTC, so a day never shifts with the viewer's zone. */
export function addDays(isoDate: string, days: number): string {
  return toIso(new Date(toUtc(isoDate).getTime() + days * DAY_MS));
}

/** Every date from `start` to `end`, inclusive. */
export function eachDate(start: string, end: string): string[] {
  const dates: string[] = [];
  for (let date = start; date <= end; date = addDays(date, 1)) {
    dates.push(date);
    if (dates.length > 400) {
      break;
    }
  }
  return dates;
}

/** A period's window, cut to what the API accepts. `capped` says it was cut. */
export function cappedWindow(
  start: string,
  end: string
): { start: string; end: string; capped: boolean } {
  const last = addDays(start, MAX_WINDOW_DAYS - 1);
  return end > last
    ? { start, end: last, capped: true }
    : { start, end, capped: false };
}

/** "Mon" and "14 Dec" for a column heading. */
export function dayHeading(isoDate: string): { weekday: string; day: string } {
  const date = toUtc(isoDate);
  return {
    weekday: new Intl.DateTimeFormat("en-GB", {
      weekday: "short",
      timeZone: "UTC",
    }).format(date),
    day: new Intl.DateTimeFormat("en-GB", {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    }).format(date),
  };
}

/** Clock times of a shift in words; a shift with no printed hours is all day. */
export function shiftTimes(entry: {
  all_day: boolean;
  starts_at_local?: string | null;
  ends_at_local?: string | null;
}): string {
  if (entry.all_day || !entry.starts_at_local || !entry.ends_at_local) {
    return "All day";
  }
  return `${entry.starts_at_local.slice(11, 16)} to ${entry.ends_at_local.slice(11, 16)}`;
}

/**
 * The period to show: the requested one when it is in the list, otherwise the
 * one holding `today`, otherwise the newest (the list is newest first).
 */
export function pickPeriod<
  T extends { id: string; period_start: string; period_end: string },
>(periods: T[], requestedId: string | undefined, today: string): T | undefined {
  const requested = periods.find((period) => period.id === requestedId);
  if (requested) {
    return requested;
  }
  return (
    periods.find(
      (period) => period.period_start <= today && today <= period.period_end
    ) ?? periods[0]
  );
}

/** Today's date in Grenada (America/Grenada, UTC-4), not the server's UTC day. */
export function todayInGrenada(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Grenada",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** The hour of the day in Grenada, 0 to 23. */
export function grenadaHour(now: Date = new Date()): number {
  return Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "America/Grenada",
      hour: "2-digit",
      hourCycle: "h23",
    }).format(now)
  );
}
