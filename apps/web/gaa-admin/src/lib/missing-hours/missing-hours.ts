import "server-only";

import { missingHoursSchema } from "@barrelsgd/api-client";
import {
  getAuthApiBaseUrl,
  getAuthApiPrefix,
  getSessionCookieName,
} from "@/lib/auth-config";
import { readSessionCookie } from "@/lib/server-session";

export const STATION_ID = "78958";

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

/** The chosen UTC day when it is a real calendar date, else today (UTC). */
export function cleanDay(
  input: string | string[] | undefined,
  now: Date = new Date()
): string {
  if (typeof input === "string" && DAY.test(input)) {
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
 * (`GET /eregister/org/missing-hours`, key `eregister.missing_hours.read`), called
 * with the signed-in session cookie. A 403 can be a missing key or a fresh-login
 * or two-step requirement, so it gets one message.
 */
export async function loadMissingHours(day: string) {
  const secret = await readSessionCookie();
  if (!secret) throw new Error("Sign in to view the missing hours.");
  const query = new URLSearchParams({
    end: day,
    start: day,
    station_id: STATION_ID,
  });
  const response = await fetch(
    new URL(
      `${getAuthApiPrefix()}/eregister/org/missing-hours?${query}`,
      getAuthApiBaseUrl()
    ),
    {
      headers: {
        Cookie: `${getSessionCookieName()}=${encodeURIComponent(secret)}`,
      },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    }
  );
  if (response.status === 401)
    throw new Error("Sign in again to view the missing hours.");
  if (response.status === 403)
    throw new Error("Your account cannot view the missing hours.");
  if (response.status === 422)
    throw new Error("This station has no observer hours to check.");
  if (!response.ok)
    throw new Error("The missing hours are unavailable. Try again later.");
  return missingHoursSchema.parse(await response.json());
}
