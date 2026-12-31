// How early an hour can be typed: half a day is longer than anybody keys ahead, and a
// day typed for a missed hour of yesterday or last month stays in the past.
const AHEAD_MS = 12 * 3_600_000;

/**
 * The observation time is the Day (YY) and Hour (GG) keyed in Identification, in
 * the latest month that puts it at most 12 hours ahead of now. That is the next month
 * for the coming 00 UTC hour at the end of a month, and the previous one for a day
 * that is further ahead or that this month lacks. The register takes an hour from one
 * hour before it, and refuses it until then. It also refuses a day that neither month
 * has. Blank or invalid entries fall back to the current UTC hour.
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
  // 29 February becomes 1 March in most years: another day than the one typed.
  return (
    [inMonth(1), inMonth(0)].find(
      (time) => time.getUTCDate() === d && time.getTime() <= latest
    ) ?? inMonth(-1)
  );
}
