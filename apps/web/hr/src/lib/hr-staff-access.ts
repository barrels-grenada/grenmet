import "server-only";

import type {
  ClientInstance,
  RolePublic,
  UserRoleAssignmentPublic,
} from "@barrelsgd/api-client";
import {
  authCreateRoleAssignment,
  authCreateRoleAssignmentStatus201Schema,
  authDeleteRoleAssignment,
  authGetRoleAssignments,
  authGetRoleAssignmentsStatus200Schema,
  authGetRoles,
  authGetRolesStatus200Schema,
  userRoleAssignmentCreateSchema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import type { JobRolesOutcome } from "@/lib/hr-job-roles";
import type { HrLoad } from "@/lib/hr-load";
import { loadHr } from "@/lib/hr-load";
import { sendHr } from "@/lib/hr-setup-write";
import type { RoleGift } from "@/lib/staff-access-form";

const PAGE_SIZE = 100;

async function allRoles(client: ClientInstance): Promise<RolePublic[]> {
  const roles: RolePublic[] = [];
  for (let page = 1; ; page += 1) {
    const read = authGetRolesStatus200Schema.parse(
      await authGetRoles({ client, query: { page, size: PAGE_SIZE } }).unwrap()
    );
    roles.push(...read.data);
    if (read.data.length === 0 || roles.length >= read.count) {
      return roles;
    }
  }
}

export interface RolesOfPerson {
  assignments: UserRoleAssignmentPublic[];
  roles: RolePublic[];
}

/** Every role there is and every role this person holds, in any organisation. */
export function loadRolesOfPerson(
  accessToken: string,
  userId: string
): Promise<HrLoad<RolesOfPerson>> {
  return loadHr("hr-staff-access", accessToken, async (client) => {
    const [roles, assignments] = await Promise.all([
      allRoles(client),
      authGetRoleAssignments({ client, query: { user_id: userId } }).unwrap(),
    ]);
    return {
      roles,
      assignments:
        authGetRoleAssignmentsStatus200Schema.parse(assignments).data,
    };
  });
}

/**
 * `sendHr`, with three answers told apart: a code is needed; the page is older than
 * what is stored (404, 409); and the API's own sentence for a 422, such as a last
 * day it does not take.
 */
export async function sendAccess<T>(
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
        const { code, detail: message, status } = error;
        if (status === 403 && code === "step_up_required") {
          told = { ok: false, reason: "step-up" };
        } else if (status === 404 || status === 409) {
          told = { ok: false, reason: "stale", message };
        } else if (status === 422) {
          told = { ok: false, reason: "refused", message };
        }
      }
      throw error;
    }
  });
  return told ?? outcome;
}

export async function giveRole(
  accessToken: string,
  person: {
    /** The department the page showed, for a role of one department. */
    departmentId?: string | null;
    organisationId: string;
    userId: string;
  },
  { roleId, scope, until }: RoleGift
): Promise<JobRolesOutcome<unknown>> {
  const body = userRoleAssignmentCreateSchema.safeParse({
    ...(scope === "DEPARTMENT" && { department_id: person.departmentId }),
    effective_to: until,
    organisation_id: person.organisationId,
    role_id: roleId,
    scope,
    user_id: person.userId,
  });
  if (!body.success) {
    return { ok: false, reason: "invalid" };
  }
  return await sendAccess("hr-staff-access-give", accessToken, async (client) =>
    authCreateRoleAssignmentStatus201Schema.parse(
      await authCreateRoleAssignment({ body: body.data, client }).unwrap()
    )
  );
}

export function endRole(
  accessToken: string,
  assignmentId: string
): Promise<JobRolesOutcome<unknown>> {
  return sendAccess("hr-staff-access-end", accessToken, (client) =>
    authDeleteRoleAssignment({
      client,
      path: { assignment_id: assignmentId },
    }).unwrap()
  );
}
