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

export async function sendAccess<T>(
  scope: string,
  accessToken: string,
  write: (client: ClientInstance) => Promise<T>
): Promise<JobRolesOutcome<T>> {
  let needsCode = false;
  const outcome = await sendHr(scope, accessToken, async (client) => {
    try {
      return await write(client);
    } catch (error) {
      needsCode =
        isAuthApiError(error) &&
        error.status === 403 &&
        error.code === "step_up_required";
      throw error;
    }
  });
  return needsCode ? { ok: false, reason: "step-up" } : outcome;
}

export async function giveRole(
  accessToken: string,
  person: { organisationId: string; userId: string },
  { roleId, scope, until }: RoleGift
): Promise<JobRolesOutcome<unknown>> {
  const body = userRoleAssignmentCreateSchema.safeParse({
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
