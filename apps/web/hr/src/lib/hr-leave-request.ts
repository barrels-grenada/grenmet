import "server-only";

import {
  hrCreateLeaveRequestStatus201Schema,
  hrGetWorkingDaysStatus200Schema,
  type LeaveRequestPublic,
  type LeaveType,
  leaveRequestCreateSchema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

export type LeaveRequestOutcome =
  | { ok: true; request: LeaveRequestPublic }
  /** The API refused with a reason the person can act on (400, 403, 404, 409). Expected, not reported. */
  | { ok: false; reason: "refused"; message: string }
  /** The dates hold no working days, so there is nothing to request. */
  | { ok: false; reason: "no-working-days" }
  /** The API rejected the values (422). */
  | { ok: false; reason: "invalid" }
  /** Any other failure. Reported without the person's details. */
  | { ok: false; reason: "unavailable" };

export interface LeaveRequestFields {
  /** Days as typed; null asks the API's working-day count for the range. */
  daysRequested: number | null;
  /** From the person's own employment read, never from the form. */
  departmentId: string;
  endDate: string;
  leaveType: LeaveType;
  note: string;
  startDate: string;
}

const REFUSED = new Set([400, 403, 404, 409]);

function refusal(error: unknown): LeaveRequestOutcome | null {
  if (!isAuthApiError(error)) {
    return null;
  }
  if (error.status === 422) {
    return { ok: false, reason: "invalid" };
  }
  if (REFUSED.has(error.status)) {
    return { ok: false, reason: "refused", message: error.detail };
  }
  return null;
}

async function workingDays(
  accessToken: string,
  fields: LeaveRequestFields
): Promise<number> {
  const query = new URLSearchParams({
    start: fields.startDate,
    end: fields.endDate,
    leave_type: fields.leaveType,
  });
  const result = await authApiFetch(
    getAuthConfig(),
    `/hr/leave/working-days?${query}`,
    {
      parse: (payload: unknown) =>
        hrGetWorkingDaysStatus200Schema.parse(payload),
    },
    { accessToken }
  );
  return result.working_days;
}

/**
 * Submit the signed-in person's own leave request (`POST /hr/leave-requests`).
 * The API creates it for the caller only, checks `leave.request.create.self`,
 * and refuses a department that is not the caller's live employment. When the
 * person leaves the days blank, the API's working-day count for the range
 * (`GET /hr/leave/working-days`) is sent. No signature or co-approvers are sent
 * yet (#2273): the request goes straight to the department's approval chain.
 */
export async function submitLeaveRequest(
  accessToken: string,
  fields: LeaveRequestFields
): Promise<LeaveRequestOutcome> {
  try {
    const days =
      fields.daysRequested ?? (await workingDays(accessToken, fields));
    if (days <= 0) {
      return { ok: false, reason: "no-working-days" };
    }
    const parsed = leaveRequestCreateSchema.safeParse({
      department_id: fields.departmentId,
      leave_type: fields.leaveType,
      start_date: fields.startDate,
      end_date: fields.endDate,
      days_requested: String(days),
      reason: fields.note || null,
    });
    if (!parsed.success) {
      return { ok: false, reason: "invalid" };
    }
    const request = await authApiFetch(
      getAuthConfig(),
      "/hr/leave-requests",
      {
        parse: (payload: unknown) =>
          hrCreateLeaveRequestStatus201Schema.parse(payload),
      },
      { accessToken, method: "POST", body: parsed.data }
    );
    return { ok: true, request };
  } catch (error) {
    const expected = refusal(error);
    if (expected) {
      return expected;
    }
    // Only the failure goes to Sentry; dates, leave type and note never do.
    reportError(error, "hr-leave-request");
    return { ok: false, reason: "unavailable" };
  }
}
