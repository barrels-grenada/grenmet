import "server-only";

import {
  hrCreateShiftStatus201Schema,
  hrListShiftCatalogStatus200Schema,
  hrUpdateShiftStatus200Schema,
  type ShiftCatalogPublic,
  shiftCatalogCreateSchema,
  shiftCatalogUpdateSchema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { runWrite, type WriteOutcome } from "@/lib/hr-setup-write";
import { reportError } from "@/lib/report-error";

export type ShiftsLoad =
  | { ok: true; shifts: ShiftCatalogPublic[] }
  /** The API refused (needs `roster.manage` to list inactive shifts). Expected, not reported. */
  | { ok: false; reason: "not-admin" }
  | { ok: false; reason: "unavailable" };

/** Every shift type, inactive ones included (`roster.manage`, decided by the API). */
export async function loadShiftTypes(accessToken: string): Promise<ShiftsLoad> {
  try {
    const catalogue = await authApiFetch(
      getAuthConfig(),
      "/hr/rosters/shifts?include_inactive=true",
      {
        parse: (payload: unknown) =>
          hrListShiftCatalogStatus200Schema.parse(payload),
      },
      { accessToken }
    );
    return { ok: true, shifts: catalogue.data };
  } catch (error) {
    if (isAuthApiError(error) && error.status === 403) {
      return { ok: false, reason: "not-admin" };
    }
    reportError(error, "hr-setup-shifts");
    return { ok: false, reason: "unavailable" };
  }
}

export interface ShiftFields {
  breakMinutes: number;
  category: ShiftCatalogPublic["category"];
  endsNextDay: boolean;
  endTime: string | null;
  isActive: boolean;
  label: string;
  startTime: string | null;
}

/** Add a shift type (`POST /hr/rosters/shifts`, `roster.manage`). */
export function createShiftType(
  accessToken: string,
  code: string,
  fields: ShiftFields
): Promise<WriteOutcome<ShiftCatalogPublic>> {
  const parsed = shiftCatalogCreateSchema.safeParse({
    code,
    label: fields.label,
    category: fields.category,
    start_time: fields.startTime,
    end_time: fields.endTime,
    ends_next_day: fields.endsNextDay,
    break_minutes: fields.breakMinutes,
  });
  if (!parsed.success) {
    return Promise.resolve({ ok: false, reason: "invalid" });
  }
  const body = parsed.data;
  return runWrite("hr-setup-shift-create", () =>
    authApiFetch(
      getAuthConfig(),
      "/hr/rosters/shifts",
      {
        parse: (payload: unknown) =>
          hrCreateShiftStatus201Schema.parse(payload),
      },
      { accessToken, method: "POST", body }
    )
  );
}

/** Change or deactivate a shift type (`PATCH /hr/rosters/shifts/{code}`). */
export function updateShiftType(
  accessToken: string,
  code: string,
  fields: ShiftFields
): Promise<WriteOutcome<ShiftCatalogPublic>> {
  const parsed = shiftCatalogUpdateSchema.safeParse({
    label: fields.label,
    category: fields.category,
    start_time: fields.startTime,
    end_time: fields.endTime,
    ends_next_day: fields.endsNextDay,
    break_minutes: fields.breakMinutes,
    is_active: fields.isActive,
  });
  if (!parsed.success) {
    return Promise.resolve({ ok: false, reason: "invalid" });
  }
  const body = parsed.data;
  return runWrite("hr-setup-shift-update", () =>
    authApiFetch(
      getAuthConfig(),
      `/hr/rosters/shifts/${encodeURIComponent(code)}`,
      {
        parse: (payload: unknown) =>
          hrUpdateShiftStatus200Schema.parse(payload),
      },
      { accessToken, method: "PATCH", body }
    )
  );
}
