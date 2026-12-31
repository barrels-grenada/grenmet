import "server-only";
import type { LeaveRequestPublic, LeaveType } from "@barrelsgd/api-client";
import {
  hrCreateLeaveRequestStatus201Schema,
  hrGetWorkingDaysStatus200Schema,
  hrSubmitLeaveRequestStatus200Schema,
  hrUpdateLeaveRequestStatus200Schema,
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
  /** Colleagues who must all approve first; may be empty. The API checks each one. */
  coApproverUserIds: string[];
  /** Days as typed; null asks the API's working-day count for the range. */
  daysRequested: number | null;
  /** From the person's own employment read, never from the form. */
  departmentId: string;
  endDate: string;
  leaveType: LeaveType;
  note: string;
  /** The saved signature version the person saw and agreed to apply. */
  signatureVersion: string;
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
 * (`GET /hr/leave/working-days`) is sent. The saved signature version is the
 * person's consent to sign; the API refuses it if the signature changed. Named
 * co-approvers, when chosen, must all approve before the department's chain.
 */
export function submitLeaveRequest(
  accessToken: string,
  fields: LeaveRequestFields
): Promise<LeaveRequestOutcome> {
  return send(accessToken, fields, (values) =>
    authApiFetch(
      getAuthConfig(),
      "/hr/leave-requests",
      {
        parse: (payload: unknown) =>
          hrCreateLeaveRequestStatus201Schema.parse(payload),
      },
      { accessToken, method: "POST", body: values }
    )
  );
}

/**
 * Change a request that was returned, or never sent, and send it again
 * (`PATCH /hr/leave-requests/{id}`, then `/submit`). A change writes the whole
 * request, so what this form does not ask goes back as it was: contact, travel and
 * acting officer. The split of the days and the return date are only kept while the
 * days and the last day are the same. When only the second step fails the request
 * holds the new values and waits to be sent.
 */
export function resubmitLeaveRequest(
  accessToken: string,
  request: LeaveRequestPublic,
  fields: LeaveRequestFields
): Promise<LeaveRequestOutcome> {
  const path = `/hr/leave-requests/${encodeURIComponent(request.id)}`;
  return send(accessToken, fields, async (values) => {
    const sameDays =
      Number(values.days_requested) === Number(request.days_requested);
    const sameKind = values.leave_type === request.leave_type;
    const body = leaveRequestCreateSchema.parse({
      // First: these carry the usual value of everything the form does not ask.
      ...values,
      acting_officer_id: request.acting_officer_id,
      contact_phone: request.contact_phone,
      leave_address: request.leave_address,
      requires_acting_appointment: request.requires_acting_appointment,
      salary_in_advance: request.salary_in_advance,
      travel_from_date: request.travel_from_date,
      travel_to_date: request.travel_to_date,
      ...(sameDays && {
        days_with_pay: request.days_with_pay,
        days_without_pay: request.days_without_pay,
      }),
      ...(sameKind && {
        professional_appointment_subtype:
          request.professional_appointment_subtype,
      }),
      ...(values.end_date === request.end_date && {
        expected_return_date: request.expected_return_date,
      }),
    });
    await authApiFetch(
      getAuthConfig(),
      path,
      {
        parse: (payload: unknown) =>
          hrUpdateLeaveRequestStatus200Schema.parse(payload),
      },
      { accessToken, method: "PATCH", body }
    );
    return authApiFetch(
      getAuthConfig(),
      `${path}/submit`,
      {
        parse: (payload: unknown) =>
          hrSubmitLeaveRequestStatus200Schema.parse(payload),
      },
      {
        accessToken,
        method: "POST",
        body: {
          co_approver_user_ids: fields.coApproverUserIds,
          signature_version: fields.signatureVersion,
        },
      }
    );
  });
}

type CreateValues = ReturnType<typeof leaveRequestCreateSchema.parse>;

/** Counts the days when they are blank, sends, and says why it was refused. */
async function send(
  accessToken: string,
  fields: LeaveRequestFields,
  write: (values: CreateValues) => Promise<LeaveRequestPublic>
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
      signature_version: fields.signatureVersion,
      co_approver_user_ids: fields.coApproverUserIds,
    });
    if (!parsed.success) {
      return { ok: false, reason: "invalid" };
    }
    return { ok: true, request: await write(parsed.data) };
  } catch (error) {
    const expected = refusal(error);
    if (expected) {
      return expected;
    }
    // Only the failure goes to Sentry; dates, leave type, note and people never do.
    reportError(error, "hr-leave-request");
    return { ok: false, reason: "unavailable" };
  }
}
