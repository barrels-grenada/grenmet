"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { loadSetupDepartments } from "@/lib/hr-setup";
import { saveGrade } from "@/lib/hr-setup-grades";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { loadOrganisationGrades } from "@/lib/hr-staff";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { isPathSegment } from "@/lib/page-query";
import { requirePageSession } from "@/lib/page-session";
import { parseGradeForm } from "@/lib/setup-form-parse";
import type { SetupFormState } from "@/lib/setup-form-state";

const NO_ACCESS = "You cannot change grades in this organisation.";
const UNAVAILABLE = "We could not check this just now. Try again.";

function error(message: string): SetupFormState {
  return { status: "error", message };
}

/** The grade's own department (edit), or the chosen one of this organisation (new). */
async function findDepartment(
  accessToken: string,
  organisationId: string,
  gradeId: string,
  chosen: FormDataEntryValue | null
): Promise<{ id: string; ok: true } | { message: string; ok: false }> {
  if (gradeId) {
    const grades = await loadOrganisationGrades(accessToken, organisationId);
    if (!grades.ok) {
      return {
        message: grades.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS,
        ok: false,
      };
    }
    const grade = grades.grades.find((item) => item.id === gradeId);
    return grade
      ? { id: grade.department_id, ok: true }
      : { message: "This grade is not in this organisation.", ok: false };
  }
  const departments = await loadSetupDepartments(accessToken, organisationId);
  if (!departments.ok) {
    return {
      message: departments.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS,
      ok: false,
    };
  }
  const department = departments.departments.find((item) => item.id === chosen);
  return department
    ? { id: department.id, ok: true }
    : {
        message: "Choose one of this organisation's departments.",
        ok: false,
      };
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
  const list = `/${orgSlug}/setup/grades`;
  // The id comes from the browser: only a checked one goes into the way back.
  const back = isPathSegment(gradeId) ? `${list}/${gradeId}` : list;
  const { refusal, session } = await requirePageSession(back, data);
  if (refusal) {
    return { status: "error", message: refusal };
  }
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state !== "granted") {
    return error(NO_ACCESS);
  }
  const parsed = parseGradeForm(data);
  if (!parsed.ok) {
    return error(parsed.message);
  }
  const department = await findDepartment(
    session.accessToken,
    access.organisation.id,
    gradeId,
    data.get("department")
  );
  if (!department.ok) {
    return error(department.message);
  }
  const outcome = await saveGrade(
    session.accessToken,
    gradeId || randomUUID(),
    {
      ...parsed.value,
      departmentId: department.id,
    }
  );
  if (!outcome.ok) {
    return error(writeFailureMessage(outcome, "grade"));
  }
  revalidatePath(`/${orgSlug}/setup/grades`);
  revalidatePath(`/${orgSlug}/setup`);
  return { status: "done", message: `${outcome.value.label} saved.` };
}
