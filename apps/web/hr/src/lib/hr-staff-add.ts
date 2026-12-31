import "server-only";
import type { StaffAddResult } from "@barrelsgd/api-client";
import {
  hrAddStaffMemberStatus200Schema,
  staffAddInputSchema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

export type StaffAddOutcome =
  | { ok: true; result: StaffAddResult }
  /** The API refused with a reason the person can act on (403, 404, 409). Expected, not reported. */
  | { ok: false; reason: "refused"; message: string }
  /** The API rejected the typed values (422). */
  | { ok: false; reason: "invalid" }
  /** Any other failure. Reported without the person's details. */
  | { ok: false; reason: "unavailable" };

export interface StaffAddFields {
  departmentId: string;
  email: string;
  /** The account the page showed; the API refuses when the email has another one. */
  expectedUserId?: string;
  /** The version the page showed; the API refuses when it changed since. */
  expectedVersion?: string;
  firstName: string;
  gradeId: string;
  lastName: string;
  organisationId: string;
}

/**
 * Add staff in one step (#3237): `POST /hr/org/staff` finds or creates the
 * account, saves the department and grade, approves the registration and
 * emails the person once. The API checks the caller's keys; this app only
 * sends the request and says what came back. Roles are not sent: the staff
 * role comes with approval and other roles are granted by an administrator.
 */
export async function addStaffMember(
  accessToken: string,
  fields: StaffAddFields
): Promise<StaffAddOutcome> {
  const parsed = staffAddInputSchema.safeParse({
    email: fields.email,
    organisation_id: fields.organisationId,
    department_id: fields.departmentId,
    grade_id: fields.gradeId,
    first_name: fields.firstName || null,
    last_name: fields.lastName || null,
    expected_user_id: fields.expectedUserId ?? null,
    expected_version: fields.expectedVersion ?? null,
  });
  if (!parsed.success) {
    return { ok: false, reason: "invalid" };
  }
  try {
    const body = parsed.data;
    const result = await authApiFetch(
      getAuthConfig(),
      "/hr/org/staff",
      {
        parse: (payload: unknown) =>
          hrAddStaffMemberStatus200Schema.parse(payload),
      },
      { accessToken, method: "POST", body }
    );
    return { ok: true, result };
  } catch (error) {
    if (isAuthApiError(error)) {
      if (error.status === 422) {
        return { ok: false, reason: "invalid" };
      }
      if ([403, 404, 409].includes(error.status)) {
        return { ok: false, reason: "refused", message: error.detail };
      }
    }
    // Only the failure itself goes to Sentry; the typed email and names never do.
    reportError(error, "hr-staff-add");
    return { ok: false, reason: "unavailable" };
  }
}
