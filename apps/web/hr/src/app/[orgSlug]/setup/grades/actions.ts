"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { loadSetupDepartments } from "@/lib/hr-setup";
import { saveGrade } from "@/lib/hr-setup-grades";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { loadOrganisationGrades } from "@/lib/hr-staff";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requireSession } from "@/lib/session";
import { parseGradeForm } from "@/lib/setup-form-parse";
import type { SetupFormState } from "@/lib/setup-form-state";

const NO_ACCESS = "You cannot change grades in this organisation.";
const UNAVAILABLE = "We could not check this just now. Try again.";

function error(message: string): SetupFormState {
  return { status: "error", message };
}

/**
 * Add a grade (`gradeId` empty) or change one. The slug is checked against
 * the person's own organisations again here. The department must be one of
 * this organisation's departments (new grade) or the grade's own (edit): both
 * are read from the API now, never taken from the form. The API then checks
 * `hr.setup.manage`.
 */
export async function saveGradeAction(
  orgSlug: string,
  gradeId: string,
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const session = await requireSession(`/${orgSlug}/setup/grades`);
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state !== "granted") {
    return error(NO_ACCESS);
  }
  const parsed = parseGradeForm(data);
  if (!parsed.ok) {
    return error(parsed.message);
  }
  const organisationId = access.organisation.id;
  let departmentId: string;
  if (gradeId) {
    const grades = await loadOrganisationGrades(
      session.accessToken,
      organisationId
    );
    if (!grades.ok) {
      return error(grades.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS);
    }
    const existing = grades.grades.find((grade) => grade.id === gradeId);
    if (!existing) {
      return error("This grade is not in this organisation.");
    }
    departmentId = existing.department_id;
  } else {
    const departments = await loadSetupDepartments(
      session.accessToken,
      organisationId
    );
    if (!departments.ok) {
      return error(
        departments.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS
      );
    }
    const chosen = data.get("department");
    const department = departments.departments.find(
      (item) => item.id === chosen
    );
    if (!department) {
      return error("Choose one of this organisation's departments.");
    }
    departmentId = department.id;
  }
  const outcome = await saveGrade(
    session.accessToken,
    gradeId || randomUUID(),
    {
      ...parsed.value,
      departmentId,
    }
  );
  if (!outcome.ok) {
    return error(writeFailureMessage(outcome, "grade"));
  }
  revalidatePath(`/${orgSlug}/setup/grades`);
  revalidatePath(`/${orgSlug}/setup`);
  return { status: "done", message: `${outcome.value.label} saved.` };
}
