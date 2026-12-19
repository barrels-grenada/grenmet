import "server-only";
import type { ShiftCatalogPublic } from "@barrelsgd/api-client";
import {
  hrCreateShiftStatus201Schema,
  hrListShiftCatalogStatus200Schema,
  hrUpdateShiftStatus200Schema,
  shiftCatalogCreateSchema,
  shiftCatalogUpdateSchema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { runWrite } from "@/lib/hr-setup-write";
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
  /** The category before an edit; when it differs, the category flags are re-derived. */
  previousCategory?: ShiftCatalogPublic["category"] | null;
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

/** Category-derived flags: the same defaults the API and the GMS portal apply. */
function deriveCategoryFlags(category: ShiftCatalogPublic["category"]) {
  const isLeave = category === "LEAVE";
  return {
    counts_as_work_hours: category === "WORK",
    needs_reason: isLeave,
    needs_approval: isLeave,
  };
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
    // The API applies only sent fields, so a new category needs its flags
    // sent too; an unchanged category keeps any override already saved.
    ...(fields.previousCategory && fields.previousCategory !== fields.category
      ? deriveCategoryFlags(fields.category)
      : {}),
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
