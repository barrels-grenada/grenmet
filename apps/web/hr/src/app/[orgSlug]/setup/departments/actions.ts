"use server";

import { revalidatePath } from "next/cache";
import type { AddDepartmentState } from "@/lib/add-department-state";
import { addDepartment } from "@/lib/hr-setup";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requirePageSession } from "@/lib/page-session";
import { DEPARTMENT_NAME_MAX } from "@/lib/setup-sections";

const NO_ACCESS = "You cannot add departments in this organisation.";

/**
 * Add a department from the setup screen. The organisation comes from the
 * slug in the path, checked against the person's own list again here; the
 * API then checks the permission key.
 */
export async function addDepartmentAction(
  orgSlug: string,
  _previous: AddDepartmentState,
  data: FormData
): Promise<AddDepartmentState> {
  const { refusal, session } = await requirePageSession(
    `/${orgSlug}/setup/departments`,
    data
  );
  if (refusal) {
    return { status: "error", message: refusal };
  }
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state !== "granted") {
    return { status: "error", message: NO_ACCESS };
  }
  const raw = data.get("name");
  const name = typeof raw === "string" ? raw.trim() : "";
  if (!name || name.length > DEPARTMENT_NAME_MAX) {
    return {
      status: "error",
      message: `Enter a department name of up to ${DEPARTMENT_NAME_MAX} characters.`,
    };
  }
  const outcome = await addDepartment(
    session.accessToken,
    access.organisation.id,
    access.organisation.slug,
    name
  );
  if (outcome.ok) {
    revalidatePath(`/${orgSlug}/setup/departments`);
    revalidatePath(`/${orgSlug}/setup`);
    return { status: "done", message: `${outcome.name} added.` };
  }
  if (outcome.reason === "refused") {
    return { status: "error", message: outcome.message };
  }
  if (outcome.reason === "invalid") {
    return {
      status: "error",
      message: "Use letters or numbers in the department name.",
    };
  }
  return {
    status: "error",
    message: "We could not add this department just now. Try again.",
  };
}
