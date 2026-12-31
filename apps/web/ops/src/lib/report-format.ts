/** Grenada times and days as the report pages write them. */

export function when(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", {
    timeZone: "America/Grenada",
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-GB", {
    timeZone: "America/Grenada",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** A calendar day (`YYYY-MM-DD`), which has no time zone of its own. */
export function longDay(day: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", {
    timeZone: "UTC",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

export function shortDay(day: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** Until this hour the day that ended is the one still to report. */
const MORNING = "06:00";

/**
 * The day to offer for a new report: the one that ended, in the first hours after
 * midnight and while it is not sent, and otherwise today.
 */
export function dayToReport(
  today: string,
  now: string,
  allSent: (day: string) => boolean
): string {
  const before = new Date(`${today}T12:00:00Z`);
  before.setUTCDate(before.getUTCDate() - 1);
  const yesterday = before.toISOString().slice(0, 10);
  return clock(now) < MORNING && !allSent(yesterday) ? yesterday : today;
}

const AIRPORTS: Record<string, string> = {
  TGPY: "Maurice Bishop International",
  TGPZ: "Herbert A. Blaize",
};

/** The airports that a choice always offers. */
export const AIRPORT_CODES = Object.keys(AIRPORTS);

/** An airport by name where we know it; the code always stands with it. */
export function airportName(code: string | null | undefined): string {
  if (!code) return "Airport not named";
  const name = AIRPORTS[code];
  return name ? `${name} (${code})` : code;
}
