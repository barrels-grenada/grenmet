"use server";

import { employmentStatusSchema } from "@barrelsgd/api-client";
import { revalidatePath } from "next/cache";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { loadOrganisationGrades, loadStaffRecord } from "@/lib/hr-staff";
import { changeEmploymentStatus, moveStaff } from "@/lib/hr-staff-edit";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requirePageSession } from "@/lib/page-session";
import type { SetupFormState } from "@/lib/setup-form-state";

const NO_ACCESS = "You cannot change staff records in this organisation.";
const UNAVAILABLE = "We could not check this just now. Try again.";
const STEP_UP_MESSAGE =
  "Confirm your sign-in with two-step verification, then try again.";

function error(message: string): SetupFormState {
  return { status: "error", message };
}

function text(data: FormData, key: string): string {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
}

/**
 * The slug is re-checked against the person's own organisations and the
 * record is read again from that organisation, so a foreign or unknown id is
 * refused here before anything is written. Nothing but the chosen value comes
 * from the form.
 */
async function findRecord(orgSlug: string, userId: string, data: FormData) {
  const { refusal, session } = await requirePageSession(
    `/${orgSlug}/staff/${userId}`,
    data
  );
  if (refusal) {
    return { ok: false as const, state: error(refusal) };
  }
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state !== "granted") {
    return { ok: false as const, state: error(NO_ACCESS) };
  }
  const load = await loadStaffRecord(
    session.accessToken,
    access.organisation.id,
    userId
  );
  if (!load.ok) {
    return {
      ok: false as const,
      state: error(load.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS),
    };
  }
  return {
    ok: true as const,
    accessToken: session.accessToken,
    organisationId: access.organisation.id,
    record: load.record,
  };
}

/** Change a person's employment status (its own key, `hr.employment.end`, checked by the API). */
export async function changeStatusAction(
  orgSlug: string,
  userId: string,
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const found = await findRecord(orgSlug, userId, data);
  if (!found.ok) {
    return found.state;
  }
  const status = employmentStatusSchema.safeParse(text(data, "status"));
  if (!status.success) {
    return error("Choose a status from the list.");
  }
  if (status.data === found.record.employment_status) {
    return error("The person already has this status.");
  }
  const outcome = await changeEmploymentStatus(
    found.accessToken,
    found.record.user_id,
    status.data
  );
  if (outcome.ok) {
    revalidatePath(`/${orgSlug}/staff`, "layout");
    return { status: "done", message: outcome.value.message };
  }
  if (outcome.reason === "step-up") {
    return error(STEP_UP_MESSAGE);
  }
  return error(writeFailureMessage(outcome, "status"));
}

/** Move a person to another department or grade (the grade chosen decides the department). */
export async function moveStaffAction(
  orgSlug: string,
  userId: string,
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const found = await findRecord(orgSlug, userId, data);
  if (!found.ok) {
    return found.state;
  }
  const gradeId = text(data, "grade");
  if (!gradeId) {
    return error("Choose a department and grade.");
  }
  const grades = await loadOrganisationGrades(
    found.accessToken,
    found.organisationId
  );
  if (!grades.ok) {
    return error(grades.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS);
  }
  const grade = grades.grades.find(
    (item) => item.id === gradeId && item.is_active
  );
  if (!grade) {
    return error("Choose a department and grade.");
  }
  if (grade.id === found.record.grade_id) {
    return error("The person already has this department and grade.");
  }
  const outcome = await moveStaff(
    found.accessToken,
    found.organisationId,
    found.record,
    { departmentId: grade.department_id, gradeId: grade.id }
  );
  if (outcome.ok) {
    revalidatePath(`/${orgSlug}/staff`, "layout");
    return { status: "done", message: outcome.value.message };
  }
  if (outcome.reason === "step-up") {
    return error(STEP_UP_MESSAGE);
  }
  return error(writeFailureMessage(outcome, "department and grade"));
}
