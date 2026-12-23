const HOUR_MS = 3_600_000;

/**
 * The observation time is the Day (YY) and Hour (GG) keyed in Identification, in
 * the latest month that puts it at most an hour ahead of now. That is the next month
 * for the coming 00 UTC hour at the end of a month, and the previous one for a day
 * that is still ahead. Blank or invalid entries fall back to the current UTC hour.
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
  const latest = now.getTime() + HOUR_MS;
  return (
    [inMonth(1), inMonth(0)].find((time) => time.getTime() <= latest) ??
    inMonth(-1)
  );
}
