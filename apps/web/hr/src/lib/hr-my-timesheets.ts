import "server-only";
import type { TimesheetListPublic } from "@barrelsgd/api-client";
import { hrGetMyTimesheetsStatus200Schema } from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

export type MyTimesheetsLoad =
  | { ok: true; list: TimesheetListPublic }
  /** The API refused the read. Expected, not reported. */
  | { ok: false; reason: "not-granted" }
  /** Any other failure. Never shown as an empty list. */
  | { ok: false; reason: "unavailable" };

/**
 * The signed-in person's own timesheets (`GET /hr/timesheets/me`). The API
 * returns only the caller's records; the route has no organisation filter, so
 * the page says plainly that the list covers all of them.
 */
export async function loadMyTimesheets(
  accessToken: string
): Promise<MyTimesheetsLoad> {
  try {
    const list = await authApiFetch(
      getAuthConfig(),
      `/hr/timesheets/me?${new URLSearchParams({ size: "50" })}`,
      {
        parse: (payload: unknown) =>
          hrGetMyTimesheetsStatus200Schema.parse(payload),
      },
      { accessToken }
    );
    return { ok: true, list };
  } catch (error) {
    if (isAuthApiError(error) && error.status === 403) {
      return { ok: false, reason: "not-granted" };
    }
    reportError(error, "hr-my-timesheets");
    return { ok: false, reason: "unavailable" };
  }
}
