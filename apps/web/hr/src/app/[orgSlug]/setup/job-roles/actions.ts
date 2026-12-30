"use server";

import type { Message } from "@barrelsgd/api-client";
import { revalidatePath } from "next/cache";
import type { JobRolesOutcome } from "@/lib/hr-job-roles";
import {
  importJobs,
  loadJobImport,
  loadJobRoles,
  saveJobRoles,
  startJobRoles,
} from "@/lib/hr-job-roles";
import { askedAll, parseCodes, parseJobForm } from "@/lib/job-roles-form";
import type { JobRolesState } from "@/lib/job-roles-state";
import { writeWithCode } from "@/lib/job-roles-write";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requirePageSession } from "@/lib/page-session";

const NO_ACCESS = "You cannot change job roles in this organisation.";
const UNAVAILABLE = "We could not check this just now. Try again.";
const NOT_FOUND = "This is not in this organisation any more.";

function text(data: FormData, key: string): string {
  const value = data.get(key);
  return typeof value === "string" ? value : "";
}

function answer(
  previous: JobRolesState,
  status: "done" | "error",
  message: string
): JobRolesState {
  return { attempt: previous.attempt + 1, message, status };
}

/**
 * The opening of every action here: the account of the page, the slug, and then
 * whether what the form names belongs to this organisation, read from the API now.
 * After that the write, with the code of the form when there is one.
 */
async function change(
  orgSlug: string,
  previous: JobRolesState,
  data: FormData,
  prepare: (
    accessToken: string,
    organisationId: string
  ) => Promise<
    string | { write: () => Promise<JobRolesOutcome<Message>>; noun: string }
  >
): Promise<JobRolesState> {
  const { refusal, session } = await requirePageSession(
    `/${orgSlug}/setup/job-roles`,
    data
  );
  if (refusal) {
    return answer(previous, "error", refusal);
  }
  const { accessToken } = session;
  const access = await resolveOrganisationAccess(accessToken, orgSlug);
  if (access.state !== "granted") {
    return answer(previous, "error", NO_ACCESS);
  }
  const ready = await prepare(accessToken, access.organisation.id);
  if (typeof ready === "string") {
    return answer(previous, "error", ready);
  }
  const result = await writeWithCode(
    accessToken,
    data,
    ready.noun,
    ready.write
  );
  if (result.ok || result.stale) {
    revalidatePath(`/${orgSlug}`, "layout");
  }
  return result.ok
    ? answer(previous, "done", result.value.message)
    : answer(previous, "error", result.message);
}

/** Save which roles one job suggests. Nobody's access changes. */
export async function saveJobRolesAction(
  orgSlug: string,
  previous: JobRolesState,
  data: FormData
): Promise<JobRolesState> {
  return await change(
    orgSlug,
    previous,
    data,
    async (token, organisationId) => {
      const load = await loadJobRoles(token, organisationId);
      if (!load.ok) {
        return load.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS;
      }
      const gradeId = text(data, "grade");
      if (!load.value.jobs.some((job) => job.grade_id === gradeId)) {
        return NOT_FOUND;
      }
      const input = parseJobForm(data);
      return {
        noun: "list",
        write: () => saveJobRoles(token, gradeId, input),
      };
    }
  );
}

/** Fill the empty jobs of one department from its ready-made list. */
export async function startJobRolesAction(
  orgSlug: string,
  previous: JobRolesState,
  data: FormData
): Promise<JobRolesState> {
  return await change(
    orgSlug,
    previous,
    data,
    async (token, organisationId) => {
      const load = await loadJobRoles(token, organisationId);
      if (!load.ok) {
        return load.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS;
      }
      const departmentId = text(data, "department");
      if (!load.value.starter_department_ids.includes(departmentId)) {
        return NOT_FOUND;
      }
      return {
        noun: "ready-made list",
        write: () => startJobRoles(token, departmentId),
      };
    }
  );
}

/** Add the ticked jobs of the airport structure to one department. */
export async function importJobsAction(
  orgSlug: string,
  previous: JobRolesState,
  data: FormData
): Promise<JobRolesState> {
  return await change(
    orgSlug,
    previous,
    data,
    async (token, organisationId) => {
      const load = await loadJobImport(token, organisationId);
      if (!load.ok) {
        return load.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS;
      }
      const departmentId = text(data, "department");
      const department = load.value.departments.find(
        (item) => item.department_id === departmentId
      );
      if (!department) {
        return NOT_FOUND;
      }
      const codes = parseCodes(data);
      if (codes.length === 0) {
        return "Tick at least one job to add.";
      }
      if (!askedAll(data, codes, department.missing)) {
        revalidatePath(`/${orgSlug}`, "layout");
        return "Nothing was added: the jobs of this department have changed since the page was opened. Check the list again.";
      }
      return {
        noun: "import",
        write: () => importJobs(token, departmentId, codes),
      };
    }
  );
}
