/**
 * The times a coded METAR, SPECI or TAF states about itself, for the time fields
 * beside it. A message gives a day of the month only, so the month is worked out
 * from the clock: an observation is the latest such day that is not in the
 * future, and an issue time lies at most six hours ahead. Pure; it reads the heading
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
const LONGEST_TAF_MS = 30 * HOUR_MS;
/** An observation is often typed a few minutes before the hour it is for. */
const OBSERVED_AHEAD_MS = HOUR_MS;
/** From this age the desk says how old an observation is. */
const OLD_OBSERVATION_MS = 2 * HOUR_MS;
/** A routine TAF is replaced after six hours. */
const OLD_ISSUE_MS = 6 * HOUR_MS;
/** A TAF is written this long before its issue at most. */
const ISSUE_AHEAD_MS = 6 * HOUR_MS;
/** An observation this far ahead of the clock is more likely a slip. */
const SOON_MS = 15 * 60_000;

const HEADING =
  /^\s*(?:(METAR|SPECI|TAF)\s+)?(?:(?:COR|AMD|CC[A-Z])\s+)*[A-Z]{4}\s+(\d{2})(\d{2})(\d{2})Z(?=[\s=]|$)(?:\s+(\d{2})(\d{2})\/(\d{2})(\d{2})(?=[\s=]|$))?/iu;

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
  const ahead = kind === "TAF" ? ISSUE_AHEAD_MS : OBSERVED_AHEAD_MS;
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
  // A TAF covers 30 hours at most, and an amendment can come late in them.
  const from = latest(
    new Date(stated.getTime() + DAY_MS),
    fromDay,
    fromHour * 60
  );
  if (!from || stated.getTime() - from.getTime() > LONGEST_TAF_MS)
    return issued;
  const to = latest(
    new Date(from.getTime() + LONGEST_TAF_MS),
    toDay,
    toHour * 60
  );
  if (!to || to <= from) return issued;
  return { ...issued, valid_from: toInput(from), valid_to: toInput(to) };
}

const LABELS = {
  issued_at: "This issue time",
  observed_at: "This observation",
  valid_from: "This validity start",
} as const;

function ago(ms: number): string {
  const hours = Math.floor(ms / HOUR_MS);
  if (hours < 48) return `${hours} hours`;
  return `${Math.floor(hours / 24)} days`;
}

/**
 * What a person must not miss about one time: an observation or issue that is
 * old, a time too far ahead of the clock, a TAF that has ended, or a time that
 * is not the one the message states. Null when there is nothing to say.
 */
export function timeWarning(
  key: TimeKey,
  value: string,
  stated: MessageTimes,
  now: Date
): string | null {
  const time = value ? new Date(`${value}Z`).getTime() : Number.NaN;
  if (Number.isNaN(time)) return null;
  const said = stated[key];
  // The message has no month, so only its day, hour and minute can disagree.
  if (said && said.slice(8) !== value.slice(8, 16)) {
    return `The message says day ${said.slice(8, 10)}, ${said.slice(11)} UTC.`;
  }
  const age = now.getTime() - time;
  if (key === "observed_at" && -age > SOON_MS) {
    return `${LABELS[key]} is ahead of the time now.`;
  }
  if (
    (key === "issued_at" && -age > ISSUE_AHEAD_MS) ||
    (key === "valid_from" && -age > LONGEST_TAF_MS)
  ) {
    return `${LABELS[key]} is ${ago(-age)} ahead.`;
  }
  if (key === "valid_to" && age >= 0) return "This TAF has ended.";
  if (
    (key === "observed_at" && age >= OLD_OBSERVATION_MS) ||
    (key === "issued_at" && age >= OLD_ISSUE_MS)
  ) {
    return `${LABELS[key]} is ${ago(age)} old.`;
  }
  return null;
}
