import "server-only";
import type { EmploymentStatus, StaffRecord } from "@barrelsgd/api-client";
import {
  employmentAdminUpdateSchema,
  hrUpdateStaffSetupStatus200Schema,
  staffInputSchema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { runWrite } from "@/lib/hr-setup-write";

/** The API's refusal for a change that needs a fresh two-step sign-in (403 `step_up_required`). */
export type StaffEditOutcome =
  | WriteOutcome<{ message: string }>
  | { ok: false; reason: "step-up" };

const STEP_UP = /two-step verification|authenticator/iu;

/** One write on a staff record; a 403 that asks for a fresh code is told apart. */
export async function guarded(
  scope: string,
  call: () => Promise<unknown>,
  message: string
): Promise<StaffEditOutcome> {
  // A step-up refusal is a 403 like any other, so it is told apart first.
  let stepUp = false;
  const outcome = await runWrite(scope, async () => {
    try {
      await call();
    } catch (error) {
      if (
        isAuthApiError(error) &&
        error.status === 403 &&
        (error.code === "step_up_required" || STEP_UP.test(error.detail))
      ) {
        stepUp = true;
      }
      throw error;
    }
    return { message };
  });
  return stepUp ? { ok: false, reason: "step-up" } : outcome;
}

/**
 * Change one person's employment status (`PATCH /hr/employment/{user_id}`).
 * The API decides who may (`hr.employment.end` over the person, the
 * organisation-wide rule for someone holding an all-scope role, a fresh
 * two-step sign-in for a console role) and it refuses a change of your own
 * status. Only the status is sent.
 */
export function changeEmploymentStatus(
  accessToken: string,
  userId: string,
  status: EmploymentStatus
): Promise<StaffEditOutcome> {
  const parsed = employmentAdminUpdateSchema.safeParse({
    employment: { status },
  });
  if (!parsed.success) {
    return Promise.resolve({ ok: false, reason: "invalid" });
  }
  const body = parsed.data;
  return guarded(
    "hr-staff-status-change",
    () =>
      authApiFetch(
        getAuthConfig(),
        `/hr/employment/${encodeURIComponent(userId)}`,
        {
          // Only success matters, so none of the reply is read or kept.
          parse: () => null,
        },
        { accessToken, method: "PATCH", body }
      ),
    "Employment status saved."
  );
}

/**
 * Move a person to another department or grade (`PUT /hr/setup/staff/{user_id}`).
 * Only the department, grade and supervisor are sent. The API leaves an
 * omitted service fact, employee number or mailbox flag as it is, so a
 * concurrent edit of those is never overwritten with a stale copy (#4134). The
 * supervisor is still sent (the API reads an omitted one as "none"), so a
 * same-department grade change keeps the one just read. A supervisor of another department cannot stay
 * (the API refuses it), so a move to a new department clears the supervisor.
 * The department is the grade's own, never typed.
 */
export function moveStaff(
  accessToken: string,
  organisationId: string,
  current: StaffRecord,
  target: { departmentId: string; gradeId: string }
): Promise<StaffEditOutcome> {
  const sameDepartment = target.departmentId === current.department_id;
  const parsed = staffInputSchema.safeParse({
    organisation_id: organisationId,
    department_id: target.departmentId,
    grade_id: target.gradeId,
    supervisor_id: sameDepartment ? (current.supervisor_id ?? null) : null,
  });
  if (!parsed.success) {
    return Promise.resolve({ ok: false, reason: "invalid" });
  }
  const body = parsed.data;
  return guarded(
    "hr-staff-move",
    () =>
      authApiFetch(
        getAuthConfig(),
        `/hr/setup/staff/${encodeURIComponent(current.user_id)}`,
        {
          parse: (payload: unknown) =>
            hrUpdateStaffSetupStatus200Schema.parse(payload),
        },
        { accessToken, method: "PUT", body }
      ),
    sameDepartment ? "Grade saved." : "Department and grade saved."
  );
}
