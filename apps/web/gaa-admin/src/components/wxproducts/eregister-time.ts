// How early an hour can be typed: half a day is longer than anybody keys ahead, and a
// day typed for a missed hour of yesterday or last month stays in the past.
const AHEAD_MS = 12 * 3_600_000;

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
 * The observation time is the Day (YY) and Hour (GG) keyed in Identification, in
 * the latest month that puts it at most 12 hours ahead of now. That is the next month
 * for the coming 00 UTC hour at the end of a month, and the previous one for a day
 * that is further ahead. The register takes an hour from one hour before it, and
 * refuses it until then. Blank or invalid entries fall back to the current UTC hour.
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
  const inMonth = (offset: number) =>
    new Date(Date.UTC(year, month + offset, d, h));
  const latest = now.getTime() + AHEAD_MS;
  return (
    [inMonth(1), inMonth(0)].find((time) => time.getTime() <= latest) ??
    inMonth(-1)
  );
}
