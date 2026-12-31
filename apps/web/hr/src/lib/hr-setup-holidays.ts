import "server-only";
import type { PublicHolidayPublic } from "@barrelsgd/api-client";
import {
  hrCreateHolidayStatus201Schema,
  hrListHolidaysStatus200Schema,
  hrRemoveHoliday,
  hrUpdateHolidayStatus200Schema,
  publicHolidayCreateSchema,
  publicHolidayUpdateSchema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { runWrite, sendHr } from "@/lib/hr-setup-write";
import { reportError } from "@/lib/report-error";

export type HolidaysLoad =
  | { ok: true; holidays: PublicHolidayPublic[] }
  /** The API refused (needs `roster.view`). Expected, not reported. */
  | { ok: false; reason: "not-admin" }
  | { ok: false; reason: "unavailable" };

/** Public holidays of one year (`GET /hr/rosters/public-holidays?year=`). */
export async function loadHolidays(
  accessToken: string,
  year: number
): Promise<HolidaysLoad> {
  try {
    const list = await authApiFetch(
      getAuthConfig(),
      `/hr/rosters/public-holidays?${new URLSearchParams({ year: String(year) })}`,
      {
        parse: (payload: unknown) =>
          hrListHolidaysStatus200Schema.parse(payload),
      },
      { accessToken }
    );
    return { ok: true, holidays: list.data };
  } catch (error) {
    if (isAuthApiError(error) && error.status === 403) {
      return { ok: false, reason: "not-admin" };
    }
    reportError(error, "hr-setup-holidays");
    return { ok: false, reason: "unavailable" };
  }
}

export interface HolidayFields {
  date: string;
  isRecurring: boolean;
  name: string;
  needsVerification: boolean;
  /** Where the date came from; sent on an edit so the API does not erase it. */
  source?: string | null;
}

/** Add a public holiday (`POST /hr/rosters/public-holidays`, `roster.holidays.manage`). */
export function createHoliday(
  accessToken: string,
  fields: HolidayFields
): Promise<WriteOutcome<PublicHolidayPublic>> {
  const parsed = publicHolidayCreateSchema.safeParse({
    name: fields.name,
    holiday_date: fields.date,
    is_recurring: fields.isRecurring,
    needs_verification: fields.needsVerification,
  });
  if (!parsed.success) {
    return Promise.resolve({ ok: false, reason: "invalid" });
  }
  const body = parsed.data;
  return runWrite("hr-setup-holiday-create", () =>
    authApiFetch(
      getAuthConfig(),
      "/hr/rosters/public-holidays",
      {
        parse: (payload: unknown) =>
          hrCreateHolidayStatus201Schema.parse(payload),
      },
      { accessToken, method: "POST", body }
    )
  );
}

/** Edit a public holiday (`PUT /hr/rosters/public-holidays/{id}`). */
export function updateHoliday(
  accessToken: string,
  holidayId: string,
  fields: HolidayFields
): Promise<WriteOutcome<PublicHolidayPublic>> {
  const parsed = publicHolidayUpdateSchema.safeParse({
    name: fields.name,
    holiday_date: fields.date,
    is_recurring: fields.isRecurring,
    needs_verification: fields.needsVerification,
    source: fields.source ?? null,
  });
  if (!parsed.success) {
    return Promise.resolve({ ok: false, reason: "invalid" });
  }
  const body = parsed.data;
  return runWrite("hr-setup-holiday-update", () =>
    authApiFetch(
      getAuthConfig(),
      `/hr/rosters/public-holidays/${encodeURIComponent(holidayId)}`,
      {
        parse: (payload: unknown) =>
          hrUpdateHolidayStatus200Schema.parse(payload),
      },
      { accessToken, method: "PUT", body }
    )
  );
}

/** Remove a public holiday (`DELETE /hr/rosters/public-holidays/{id}`, `roster.holidays.remove`). */
export function removeHoliday(
  accessToken: string,
  holidayId: string
): Promise<WriteOutcome<null>> {
  return sendHr("hr-setup-holiday-remove", accessToken, async (client) => {
    await hrRemoveHoliday({ client, path: { holiday_id: holidayId } }).unwrap();
    return null;
  });
}
