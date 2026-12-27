"use server";

import { revalidatePath } from "next/cache";
import { loadSetupDepartments } from "@/lib/hr-setup";
import type { WorkerTypeChoice } from "@/lib/hr-setup-union-coverage";
import {
  loadUnionCoverage,
  saveUnionCoverage,
} from "@/lib/hr-setup-union-coverage";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { isPathSegment } from "@/lib/page-query";
import { requirePageSession } from "@/lib/page-session";
import type { SetupFormState } from "@/lib/setup-form-state";

const NO_ACCESS = "You cannot change union coverage in this organisation.";
const UNAVAILABLE = "We could not check this just now. Try again.";
const NOT_DEPARTMENT = "This department is not in this organisation.";
const NOT_PERSON = "This person is not in this department.";
const REFUSED = "You cannot change union coverage for this person.";
const FAILED = "We could not save union coverage. Try again.";
const BAD_TYPE = "Choose a worker type from the list.";

function error(message: string): SetupFormState {
  return { status: "error", message };
}

function text(data: FormData, key: string): string {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function workerType(value: string): WorkerTypeChoice | undefined {
  if (value === "") {
    return null;
  }
  return value === "SHIFT" || value === "NON_SHIFT" ? value : undefined;
}

/**
 * Save one person's union coverage and worker type. The slug is re-checked
 * first, then the department must be one of this organisation's own and the
 * person one of that department's own staff, both read from the API now (the
 * profile read is the API's own `roster.rules.manage` check). Failures use
 * fixed wording: neither the API's text nor any name is ever shown or logged.
 */
export async function saveCoverageAction(
  orgSlug: string,
  departmentId: string,
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const list = `/${orgSlug}/setup/roster-rules`;
  // The id comes from the browser: only a checked one goes into the way back.
  const back = isPathSegment(departmentId)
    ? `${list}/${departmentId}/union`
    : list;
  const { refusal, session } = await requirePageSession(back, data);
  if (refusal) {
    return { status: "error", message: refusal };
  }
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state !== "granted") {
    return error(NO_ACCESS);
  }
  const type = workerType(text(data, "worker_type"));
  if (type === undefined) {
    return error(BAD_TYPE);
  }
  const departments = await loadSetupDepartments(
    session.accessToken,
    access.organisation.id
  );
  if (!departments.ok) {
    return error(
      departments.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS
    );
  }
  if (!departments.departments.some((item) => item.id === departmentId)) {
    return error(NOT_DEPARTMENT);
  }
  const coverage = await loadUnionCoverage(session.accessToken, departmentId);
  if (!coverage.ok) {
    return error(coverage.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS);
  }
  const userId = text(data, "user_id");
  const person = coverage.profiles.find((item) => item.user_id === userId);
  if (!person) {
    return error(NOT_PERSON);
  }
  const outcome = await saveUnionCoverage(
    session.accessToken,
    person.user_id,
    data.get("union_covered") === "on",
    type
  );
  if (!outcome.ok) {
    return error(outcome.reason === "refused" ? REFUSED : FAILED);
  }
  revalidatePath(`/${orgSlug}/setup/roster-rules`, "layout");
  return { status: "done", message: "Union coverage saved." };
}
