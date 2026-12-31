"use server";

import { revalidatePath } from "next/cache";
import type { AddStaffState } from "@/lib/add-staff-state";
import { loadOrganisationGrades } from "@/lib/hr-staff";
import { addStaffMember } from "@/lib/hr-staff-add";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requirePageSession } from "@/lib/page-session";

const NO_ACCESS = "You cannot add staff in this organisation.";

function text(data: FormData, key: string): string {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Add staff from the staff list. The organisation comes from the slug in the
 * path and is checked against the person's own list; the department comes from
 * the chosen grade, read again here, never from the form.
 */
export async function addStaffAction(
  orgSlug: string,
  _previous: AddStaffState,
  data: FormData
): Promise<AddStaffState> {
  const { refusal, session } = await requirePageSession(
    `/${orgSlug}/staff`,
    data
  );
  if (refusal) {
    return { status: "error", message: refusal };
  }
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state !== "granted") {
    return { status: "error", message: NO_ACCESS };
  }
  const email = text(data, "email");
  const gradeId = text(data, "grade");
  if (!(email && gradeId)) {
    return {
      status: "error",
      message: "Enter an email address and choose a department and grade.",
    };
  }
  const grades = await loadOrganisationGrades(
    session.accessToken,
    access.organisation.id
  );
  if (!grades.ok) {
    return {
      status: "error",
      message:
        grades.reason === "unavailable"
          ? "We could not load the grades just now. Try again."
          : NO_ACCESS,
    };
  }
  const grade = grades.grades.find(
    (item) => item.id === gradeId && item.is_active
  );
  if (!grade) {
    return { status: "error", message: "Choose a department and grade." };
  }
  const outcome = await addStaffMember(session.accessToken, {
    departmentId: grade.department_id,
    email,
    firstName: text(data, "first_name"),
    gradeId: grade.id,
    lastName: text(data, "last_name"),
    organisationId: access.organisation.id,
  });
  if (outcome.ok) {
    revalidatePath(`/${orgSlug}/staff`);
    return {
      addedId: outcome.result.user_id,
      message: outcome.result.message,
      status: "done",
    };
  }
  if (outcome.reason === "refused") {
    return { status: "error", message: outcome.message };
  }
  if (outcome.reason === "invalid") {
    return { status: "error", message: "Check the email address and names." };
  }
  return {
    status: "error",
    message: "We could not add this person just now. Try again.",
  };
}
