/**
 * The times a coded METAR, SPECI or TAF states about itself, for the time fields
 * beside it. A message gives a day of the month only, so the month is worked out
 * from the clock: an observation is the latest such day that is not in the
 * future, and an issue time lies at most a day ahead. Pure; it reads the heading
 * and never the weather.
 */

export type ReportKind = "METAR" | "SPECI" | "TAF";

export const TIME_KEYS = [
  "observed_at",
  "issued_at",
  "valid_from",
  "valid_to",
] as const;
export type TimeKey = (typeof TIME_KEYS)[number];
/** Values of `datetime-local` fields, in UTC. */
export type MessageTimes = Partial<Record<TimeKey, string>>;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** An observation is often typed a few minutes before the hour it is for. */
const OBSERVED_AHEAD_MS = HOUR_MS;
/** From this age the desk says how old an observation is. */
const OLD_OBSERVATION_MS = 2 * HOUR_MS;

const HEADING =
  /^\s*(?:(METAR|SPECI|TAF)\s+)?(?:(?:COR|AMD)\s+)*[A-Z]{4}\s+(\d{2})(\d{2})(\d{2})Z(?=[\s=]|$)(?:\s+(\d{2})(\d{2})\/(\d{2})(\d{2})(?=[\s=]|$))?/iu;

/** `day` at `minutes` after midnight in the month `offset` months from `near`. */
function inMonth(near: Date, offset: number, day: number, minutes: number) {
  const time = new Date(
    Date.UTC(near.getUTCFullYear(), near.getUTCMonth() + offset, day)
  );
  // 31 does not exist in every month: such a month is passed over.
  return time.getUTCDate() === day
    ? new Date(time.getTime() + minutes * 60_000)
    : null;
}

/** The latest such day and time that is not after `limit`. */
function latest(limit: Date, day: number, minutes: number): Date | null {
  for (const offset of [0, -1, -2]) {
    const time = inMonth(limit, offset, day, minutes);
    if (time && time <= limit) return time;
  }
  return null;
}

function toInput(time: Date): string {
  return time.toISOString().slice(0, 16);
}

/** What the heading of `message` says, or nothing when it is not complete yet. */
export function timesFromMessage(
  kind: ReportKind,
  message: string,
  now: Date
): MessageTimes {
  const match = HEADING.exec(message);
  if (!match || (match[1] && match[1].toUpperCase() !== kind)) return {};
  const [day, hour, minute, fromDay, fromHour, toDay, toHour] = match
    .slice(2)
    .map((group) => (group === undefined ? undefined : Number(group)));
  if (day === undefined || hour === undefined || minute === undefined)
    return {};
  if (hour > 23 || minute > 59) return {};
  const ahead = kind === "TAF" ? DAY_MS : OBSERVED_AHEAD_MS;
  const stated = latest(
    new Date(now.getTime() + ahead),
    day,
    hour * 60 + minute
  );
  if (!stated) return {};
  if (kind !== "TAF") return { observed_at: toInput(stated) };

  const issued = { issued_at: toInput(stated) };
  if (
    fromDay === undefined ||
    fromHour === undefined ||
    toDay === undefined ||
    toHour === undefined ||
    fromHour > 23 ||
    toHour > 24
  ) {
    return issued;
  }
  // A TAF begins within a day of its issue and covers 30 hours at most.
  const from = latest(
    new Date(stated.getTime() + DAY_MS),
    fromDay,
    fromHour * 60
  );
  if (!from || stated.getTime() - from.getTime() > DAY_MS) return issued;
  const to = latest(
    new Date(from.getTime() + 30 * HOUR_MS),
    toDay,
    toHour * 60
  );
  if (!to || to <= from) return issued;
  return { ...issued, valid_from: toInput(from), valid_to: toInput(to) };
}

/** A line for an observation that is not recent; null when it is, or has no time. */
export function observationAge(observedAt: string, now: Date): string | null {
  const age = now.getTime() - new Date(`${observedAt}Z`).getTime();
  if (Number.isNaN(age) || age < OLD_OBSERVATION_MS) return null;
  const hours = Math.floor(age / HOUR_MS);
  return hours < 48
    ? `This observation is ${hours} hours old.`
    : `This observation is ${Math.floor(hours / 24)} days old.`;
}
