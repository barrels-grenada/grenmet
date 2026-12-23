import "server-only";

import { missingHoursSchema } from "@barrelsgd/api-client";
import { readRegister } from "@/lib/register-read";

export const STATION_ID = "78958";

/** The first day the register keeps hours for; the date field starts there too. */
export const FIRST_DAY = "2000-01-01";

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

/** The chosen UTC day when it is a real calendar date, else today (UTC). */
export function cleanDay(
  input: string | string[] | undefined,
  now: Date = new Date()
): string {
  if (typeof input === "string" && DAY.test(input) && input >= FIRST_DAY) {
    const parsed = new Date(`${input}T00:00:00Z`);
    if (
      !Number.isNaN(parsed.getTime()) &&
      parsed.toISOString().startsWith(input)
    ) {
      return input;
    }
  }
  return now.toISOString().slice(0, 10);
}

/**
 * One UTC day of the station's hours from FastAPI
 * (`GET /eregister/org/missing-hours`, key `eregister.missing_hours.read`).
 */
export const loadMissingHours = (day: string) =>
  readRegister("/eregister/org/missing-hours", {
    parse: (body) => missingHoursSchema.parse(body),
    query: { end: day, start: day, station_id: STATION_ID },
    refusals: { 422: "This station has no observer hours to check." },
    what: "the missing hours",
  });
