import "server-only";

import type {
  ClientInstance,
  JobImportPreview,
  JobRolesConfirmed,
  JobRolesList,
  JobRolesPlan,
  Message,
} from "@barrelsgd/api-client";
import {
  hrConfirmJobRoles,
  hrConfirmJobRolesStatus200Schema,
  hrGetJobRoles,
  hrGetJobRolesPlan,
  hrGetJobRolesPlanStatus200Schema,
  hrGetJobRolesStatus200Schema,
  hrImportJobs,
  hrImportJobsStatus200Schema,
  hrPreviewJobImport,
  hrPreviewJobImportStatus200Schema,
  hrSaveJobRoles,
  hrSaveJobRolesStatus200Schema,
  hrUseJobRolesStarter,
  hrUseJobRolesStarterStatus200Schema,
  jobImportApplySchema,
  jobRolesConfirmSchema,
  jobRolesInputSchema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { switchedOn } from "@barrelsgd/auth/server";
import { cache } from "react";
import { getAuthConfig } from "@/lib/auth-config";
import { loadMyPermissionKeys } from "@/lib/hr-access";
import type { HrLoad } from "@/lib/hr-load";
import { loadHr } from "@/lib/hr-load";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { sendHr } from "@/lib/hr-setup-write";
import type { ConfirmInput, JobInput } from "@/lib/job-roles-form";
import { reportError } from "@/lib/report-error";

const KEY = "job-roles";

/**
 * Whether to offer the roles of a job (ADR-0055): the `job-roles` release switch is on
 * and the person is a superuser, who alone may use it. Only links and pages follow
 * this; the API checks both again. An error reads as off.
 */
export const jobRolesOffered = cache(
  async (accessToken: string): Promise<boolean> => {
    const on = await switchedOn(getAuthConfig(), [KEY], (error) =>
      reportError(error, "release-switches")
    );
    if (!on.has(KEY)) {
      return false;
    }
    const access = await loadMyPermissionKeys(accessToken);
    return access.ok && access.superuser === true;
  }
);

/** The roles each job of the organisation suggests (`GET /hr/setup/job-roles`). */
export function loadJobRoles(
  accessToken: string,
  organisationId: string
): Promise<HrLoad<JobRolesList>> {
  return loadHr("hr-job-roles", accessToken, async (client) =>
    hrGetJobRolesStatus200Schema.parse(
      await hrGetJobRoles({
        client,
        query: { organisation_id: organisationId },
      }).unwrap()
    )
  );
}

/** What a job suggests for one person as they are now (`GET /hr/setup/job-roles/plan`). */
export function loadJobRolesPlan(
  accessToken: string,
  gradeId: string,
  userId: string
): Promise<HrLoad<JobRolesPlan>> {
  return loadHr("hr-job-roles-plan", accessToken, async (client) =>
    hrGetJobRolesPlanStatus200Schema.parse(
      await hrGetJobRolesPlan({
        client,
        query: { grade_id: gradeId, user_id: userId },
      }).unwrap()
    )
  );
}

/** The jobs of the airport structure that a department lacks (`GET /hr/setup/job-import`). */
export function loadJobImport(
  accessToken: string,
  organisationId: string
): Promise<HrLoad<JobImportPreview>> {
  return loadHr("hr-job-import", accessToken, async (client) =>
    hrPreviewJobImportStatus200Schema.parse(
      await hrPreviewJobImport({
        client,
        query: { organisation_id: organisationId },
      }).unwrap()
    )
  );
}

/** A write, or the API asking for a fresh authenticator code first. */
export type JobRolesOutcome<T> =
  | WriteOutcome<T>
  | { ok: false; reason: "step-up" }
  /** What the page showed is not what is stored now (409): it was read again. */
  | { ok: false; reason: "stale"; message: string };

const INVALID = { ok: false, reason: "invalid" } as const;

async function send<T>(
  scope: string,
  accessToken: string,
  write: (client: ClientInstance) => Promise<T>
): Promise<JobRolesOutcome<T>> {
  let told: JobRolesOutcome<T> | undefined;
  const outcome = await sendHr(scope, accessToken, async (client) => {
    try {
      return await write(client);
    } catch (error) {
      if (isAuthApiError(error)) {
        if (error.status === 403 && error.code === "step_up_required") {
          told = { ok: false, reason: "step-up" };
        } else if (error.status === 409) {
          told = { ok: false, reason: "stale", message: error.detail };
        }
      }
      throw error;
    }
  });
  return told ?? outcome;
}

/** Replace the list of one job (`PUT /hr/setup/job-roles/{grade_id}`). Nobody's access changes. */
export async function saveJobRoles(
  accessToken: string,
  gradeId: string,
  input: JobInput
): Promise<JobRolesOutcome<Message>> {
  const body = jobRolesInputSchema.safeParse(input);
  if (!body.success) {
    return INVALID;
  }
  return await send("hr-job-roles-save", accessToken, async (client) =>
    hrSaveJobRolesStatus200Schema.parse(
      await hrSaveJobRoles({
        body: body.data,
        client,
        path: { grade_id: gradeId },
      }).unwrap()
    )
  );
}

/** Fill the empty jobs of a department from its ready-made list. */
export function startJobRoles(
  accessToken: string,
  departmentId: string
): Promise<JobRolesOutcome<Message>> {
  return send("hr-job-roles-starter", accessToken, async (client) =>
    hrUseJobRolesStarterStatus200Schema.parse(
      await hrUseJobRolesStarter({
        body: { department_id: departmentId },
        client,
      }).unwrap()
    )
  );
}

/** Add the chosen jobs of the structure to a department. Gives nobody access. */
export async function importJobs(
  accessToken: string,
  departmentId: string,
  codes: string[]
): Promise<JobRolesOutcome<Message>> {
  const body = jobImportApplySchema.safeParse({
    codes,
    department_id: departmentId,
  });
  if (!body.success) {
    return INVALID;
  }
  return await send("hr-job-import-save", accessToken, async (client) =>
    hrImportJobsStatus200Schema.parse(
      await hrImportJobs({ body: body.data, client }).unwrap()
    )
  );
}

/** Give and end exactly the chosen roles of one person, or nothing at all. */
export async function confirmJobRoles(
  accessToken: string,
  userId: string,
  input: ConfirmInput
): Promise<JobRolesOutcome<JobRolesConfirmed>> {
  const body = jobRolesConfirmSchema.safeParse(input);
  if (!body.success) {
    return INVALID;
  }
  return await send("hr-job-roles-confirm", accessToken, async (client) =>
    hrConfirmJobRolesStatus200Schema.parse(
      await hrConfirmJobRoles({
        body: body.data,
        client,
        path: { user_id: userId },
      }).unwrap()
    )
  );
}
