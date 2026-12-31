"use server";

import { revalidatePath } from "next/cache";
import type { AddDepartmentState } from "@/lib/add-department-state";
import { addDepartment, loadSetupDepartments } from "@/lib/hr-setup";
import {
  addStandardSetup,
  hasStandardSetup,
  renameDepartment,
} from "@/lib/hr-setup-department";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { formText, openAction, refused } from "@/lib/organisation-action";
import { requirePageSession } from "@/lib/page-session";
import type { SetupFormState } from "@/lib/setup-form-state";
import { DEPARTMENT_NAME_MAX } from "@/lib/setup-sections";

const NO_ACCESS = "You cannot add departments in this organisation.";
const NO_CHANGE = "You cannot change departments in this organisation.";
const UNAVAILABLE = "We could not check this just now. Try again.";
const NAME_RULE = `Enter a department name of up to ${DEPARTMENT_NAME_MAX} characters.`;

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
    return { status: "error", message: NAME_RULE };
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

/** The department the form names, looked up again in the organisation of the slug. */
async function openDepartment(orgSlug: string, data: FormData) {
  const id = formText(data, "department");
  const opened = await openAction(
    orgSlug,
    `setup/departments/${encodeURIComponent(id)}`,
    data,
    NO_CHANGE
  );
  if (!opened.ok) {
    return opened;
  }
  const load = await loadSetupDepartments(
    opened.accessToken,
    opened.organisation.id
  );
  if (!load.ok) {
    return {
      ok: false as const,
      state: refused(load.reason === "unavailable" ? UNAVAILABLE : NO_CHANGE),
    };
  }
  const department = load.departments.find((item) => item.id === id);
  return department
    ? { ...opened, department }
    : { ok: false as const, state: refused(NO_CHANGE) };
}

/** Give one department of this organisation another name. Its code stays. */
export async function renameDepartmentAction(
  orgSlug: string,
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const opened = await openDepartment(orgSlug, data);
  if (!opened.ok) {
    return opened.state;
  }
  const name = formText(data, "name");
  if (!name || name.length > DEPARTMENT_NAME_MAX) {
    return refused(NAME_RULE);
  }
  // The API has no version of a department: an old page overwrites no newer name.
  if (data.get("shown_name") !== opened.department.name) {
    return refused(
      `The name is ${opened.department.name} by now. Load the page again before you change it.`
    );
  }
  const outcome = await renameDepartment(
    opened.accessToken,
    opened.department.id,
    name
  );
  if (!outcome.ok) {
    return refused(writeFailureMessage(outcome, "department"));
  }
  revalidatePath(`/${orgSlug}`, "layout");
  return { message: `Saved as ${outcome.value.name}.`, status: "done" };
}

/** Add what the department lacks of the ready-made setup; nothing that is there changes. */
export async function addStandardSetupAction(
  orgSlug: string,
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const opened = await openDepartment(orgSlug, data);
  if (!opened.ok) {
    return opened.state;
  }
  if (!hasStandardSetup(opened.department.id)) {
    return refused("There is no ready-made setup for this department.");
  }
  const outcome = await addStandardSetup(
    opened.accessToken,
    opened.department.id
  );
  if (!outcome.ok) {
    return refused(writeFailureMessage(outcome, "setup"));
  }
  revalidatePath(`/${orgSlug}`, "layout");
  return {
    message: "The missing grades and approval rules were added.",
    status: "done",
  };
}
