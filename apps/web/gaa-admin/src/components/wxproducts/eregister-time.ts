const HOUR_MS = 3_600_000;

function dateAndTime(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    hour: "2-digit",
    hourCycle: "h23",
    minute: "2-digit",
    month: "long",
    timeZone,
    weekday: "long",
    year: "numeric",
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? "";
  return `${part("weekday")} ${part("day")} ${part("month")} ${part("year")}, ${part("hour")}:${part("minute")}`;
}

/**
 * An observation time ("2027-01-04T00:00", UTC) with both dates, because the
 * evening hours in Grenada belong to the next UTC day.
 */
export function inBothTimes(observedAt: string): string {
  const at = new Date(`${observedAt}Z`);
  return `${dateAndTime(at, "UTC")} UTC (${dateAndTime(at, "America/Grenada")} in Grenada)`;
}

/**
 * The observation time is the Day (YY) and Hour (GG) keyed in Identification,
 * in the current UTC month. A day that would fall more than an hour in the
 * future belongs to the previous month. Blank or invalid entries fall back to
 * the current UTC hour.
 */
export function observationTime(
  day: string | undefined,
  hour: string | undefined,
  now: Date = new Date()
): Date {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const d = Number(day);
  const h = Number(hour);
  if (!(day && hour && Number.isInteger(d) && Number.isInteger(h))) {
    return new Date(Date.UTC(year, month, now.getUTCDate(), now.getUTCHours()));
  }
  const time = new Date(Date.UTC(year, month, d, h));
  if (time.getTime() > now.getTime() + HOUR_MS) {
    return new Date(Date.UTC(year, month - 1, d, h));
  }
  return time;
}
