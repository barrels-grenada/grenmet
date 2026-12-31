import "server-only";
import type { StatusStaffingPublic } from "@barrelsgd/api-client";
import { hrGetStatusStaffingStatus200Schema } from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

export type StatusStaffingLoad =
  | { ok: true; staffing: StatusStaffingPublic }
  /** The API refused with a reason the person can act on (400, 403, 404). Expected, not reported. */
  | { ok: false; reason: "refused"; message: string }
  /** Any other failure. Reported by id only. */
  | { ok: false; reason: "unavailable" };

const STAFFING_REFUSED = new Set([400, 403, 404]);

/**
 * Planned staffing for one department, day and shift
 * (`GET /hr/status-reports/staffing`, `status.report.create`, scoped). It is
 * the roster, not attendance: the person confirms each status on the form.
 */
export async function loadStatusStaffing(
  accessToken: string,
  departmentId: string,
  reportDate: string,
  shiftCode: string
): Promise<StatusStaffingLoad> {
  try {
    const staffing = await authApiFetch(
      getAuthConfig(),
      `/hr/status-reports/staffing?${new URLSearchParams({
        department_id: departmentId,
        report_date: reportDate,
        shift_code: shiftCode,
      })}`,
      {
        parse: (payload: unknown) =>
          hrGetStatusStaffingStatus200Schema.parse(payload),
      },
      { accessToken }
    );
    return { ok: true, staffing };
  } catch (error) {
    if (isAuthApiError(error) && STAFFING_REFUSED.has(error.status)) {
      return { ok: false, reason: "refused", message: error.detail };
    }
    // Only the failure goes to Sentry; no names or dates.
    reportError(error, "hr-daily-status-staffing");
    return { ok: false, reason: "unavailable" };
  }
}
