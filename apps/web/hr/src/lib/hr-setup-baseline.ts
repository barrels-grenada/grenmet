import "server-only";
import type { EmploymentType, StaffSetup } from "@barrelsgd/api-client";
import {
  balanceInputSchema,
  hrUpdateStaffBalanceStatus200Schema,
  hrUpdateStaffSetupStatus200Schema,
  staffInputSchema,
} from "@barrelsgd/api-client";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { runWrite } from "@/lib/hr-setup-write";

export interface StaffServiceFields {
  continuousServiceDate: string | null;
  employeeNumber: string | null;
  employmentType: EmploymentType | null;
  probationCompletedDate: string | null;
  probationEndDate: string | null;
  serviceDetailsSource: string | null;
  startDate: string | null;
}

/**
 * Save a person's service details (`PUT /hr/setup/staff/{user_id}`,
 * `hr.setup.manage`). Department, grade, supervisor and mailbox come from the
 * person's own record as the API just returned it, never from the form, so a
 * submit cannot move someone. `organisation_id` is the checked slug's.
 */
export function saveStaffService(
  accessToken: string,
  organisationId: string,
  current: StaffSetup,
  fields: StaffServiceFields
): Promise<WriteOutcome<{ message: string }>> {
  const parsed = staffInputSchema.safeParse({
    organisation_id: organisationId,
    department_id: current.department_id,
    grade_id: current.grade_id,
    supervisor_id: current.supervisor_id ?? null,
    mailbox_ready: current.mailbox_ready,
    employee_number: fields.employeeNumber,
    employment_type: fields.employmentType,
    start_date: fields.startDate,
    continuous_service_date: fields.continuousServiceDate,
    probation_end_date: fields.probationEndDate,
    probation_completed_date: fields.probationCompletedDate,
    service_details_source: fields.serviceDetailsSource,
  });
  if (!parsed.success) {
    return Promise.resolve({ ok: false, reason: "invalid" });
  }
  const body = parsed.data;
  return runWrite("hr-setup-staff-service-save", () =>
    authApiFetch(
      getAuthConfig(),
      `/hr/setup/staff/${encodeURIComponent(current.user_id)}`,
      {
        parse: (payload: unknown) =>
          hrUpdateStaffSetupStatus200Schema.parse(payload),
      },
      { accessToken, method: "PUT", body }
    )
  );
}

/** Record an audited opening or corrected leave balance (`POST .../balance`). */
export function saveStaffBalance(
  accessToken: string,
  userId: string,
  fields: { balance: number; leaveType: string; reason: string }
): Promise<WriteOutcome<{ message: string }>> {
  const parsed = balanceInputSchema.safeParse({
    leave_type: fields.leaveType,
    balance: fields.balance,
    reason: fields.reason,
  });
  if (!parsed.success) {
    return Promise.resolve({ ok: false, reason: "invalid" });
  }
  const body = parsed.data;
  return runWrite("hr-setup-staff-balance-save", () =>
    authApiFetch(
      getAuthConfig(),
      `/hr/setup/staff/${encodeURIComponent(userId)}/balance`,
      {
        parse: (payload: unknown) =>
          hrUpdateStaffBalanceStatus200Schema.parse(payload),
      },
      { accessToken, method: "POST", body }
    )
  );
}
