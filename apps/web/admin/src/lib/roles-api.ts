import "server-only";
import type {
  AdminOrganisationOption,
  RoleCreate,
  RoleUpdate,
} from "@barrelsgd/api-client";
import {
  adminPersonDetailSchema,
  adminRoleHolderGrantSchema,
  adminRolePublicSchema,
  authAdminAppointFirstHrAdmin,
  authAdminListOrganisations,
  authAdminReadPerson,
  authUpdateUser,
  paginatedResponseAdminOrganisationOptionSchema,
  paginatedResponseAdminPersonPublicSchema,
  paginatedResponseAdminRolePublicSchema,
  userPublicSchema,
  userRoleAssignmentPublicSchema,
  userRoleAssignmentsPublicSchema,
} from "@barrelsgd/api-client";
import {
  authApiFetch,
  authApiFetchResponse,
  requestApiClient,
} from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import type { RestoreChoices } from "@/lib/restore-account-form";

// Routes under /api/v1/auth/admin (ADR-0070). Reads and role definition writes take one key
// each (#3424); grants are superuser-only. Writes need a fresh step-up. The API owns every rule; this only
// proxies, so nothing here decides who may do what.

/** The API's largest page; roles are few, so the screen shows one page. */
export const ROLE_LIST_SIZE = 100;

export function listRoles(accessToken: string) {
  return authApiFetch(
    getAuthConfig(),
    `/auth/admin/roles?page=1&size=${ROLE_LIST_SIZE}`,
    paginatedResponseAdminRolePublicSchema,
    { accessToken }
  );
}

export function readRole(accessToken: string, roleId: string) {
  return authApiFetch(
    getAuthConfig(),
    `/auth/admin/roles/${encodeURIComponent(roleId)}`,
    adminRolePublicSchema,
    { accessToken }
  );
}

export function createRole(accessToken: string, body: RoleCreate) {
  return authApiFetch(
    getAuthConfig(),
    "/auth/admin/roles",
    adminRolePublicSchema,
    {
      accessToken,
      body,
      method: "POST",
    }
  );
}

export function updateRole(
  accessToken: string,
  roleId: string,
  body: RoleUpdate
) {
  return authApiFetch(
    getAuthConfig(),
    `/auth/admin/roles/${encodeURIComponent(roleId)}`,
    adminRolePublicSchema,
    { accessToken, body, method: "PATCH" }
  );
}

/** 204 on success; refused while anyone still holds the role (400). */
export async function deleteRole(
  accessToken: string,
  roleId: string
): Promise<void> {
  await authApiFetchResponse(
    getAuthConfig(),
    `/auth/admin/roles/${encodeURIComponent(roleId)}`,
    { accessToken, method: "DELETE" }
  );
}

export interface PeopleFilters {
  page: number;
  search?: string;
  size: number;
  status?: "active" | "inactive" | "pending";
}

export function listPeople(accessToken: string, filters: PeopleFilters) {
  const params = new URLSearchParams({
    page: String(filters.page),
    size: String(filters.size),
  });
  if (filters.search) params.set("search", filters.search);
  if (filters.status) params.set("status", filters.status);
  return authApiFetch(
    getAuthConfig(),
    `/auth/admin/people?${params}`,
    paginatedResponseAdminPersonPublicSchema,
    { accessToken }
  );
}

/**
 * Account read for the person page header. This is the legacy `GET /auth/users/{id}`: it
 * also admits managers with `user.manage` in scope, and the superuser gate in
 * `requireGate` runs first on every page, so only superusers reach it here. The proper
 * admin read is tracked in #2311; move to it when it exists.
 */
export function getUser(accessToken: string, userId: string) {
  return authApiFetch(
    getAuthConfig(),
    `/auth/users/${encodeURIComponent(userId)}`,
    userPublicSchema,
    { accessToken }
  );
}

/**
 * Restore an account that its owner closed (#5140). A new address and the removal of
 * the authenticator are only taken here: they need this console's step-up.
 */
export async function restoreClosedAccount(
  accessToken: string,
  userId: string,
  choices: RestoreChoices
) {
  const { data } = await authUpdateUser({
    body: { is_active: true, ...choices },
    client: await requestApiClient(getAuthConfig(), { accessToken }),
    path: { user_id: userId },
    validator: { response: userPublicSchema },
  });
  return data;
}

/** Plain role link: idempotent grant (ADR-0070 section 1). */
export function grantRoleLink(
  accessToken: string,
  userId: string,
  roleId: string
) {
  return authApiFetch(
    getAuthConfig(),
    `/auth/admin/people/${encodeURIComponent(userId)}/roles/${encodeURIComponent(roleId)}`,
    adminRoleHolderGrantSchema,
    { accessToken, method: "PUT" }
  );
}

/** Plain role link: idempotent revoke. */
export function revokeRoleLink(
  accessToken: string,
  userId: string,
  roleId: string
) {
  return authApiFetch(
    getAuthConfig(),
    `/auth/admin/people/${encodeURIComponent(userId)}/roles/${encodeURIComponent(roleId)}`,
    adminRoleHolderGrantSchema,
    { accessToken, method: "DELETE" }
  );
}

export function listRoleAssignments(accessToken: string, userId: string) {
  return authApiFetch(
    getAuthConfig(),
    `/auth/admin/role-assignments?user_id=${encodeURIComponent(userId)}`,
    userRoleAssignmentsPublicSchema,
    { accessToken }
  );
}

/** 204 on success. */
export async function revokeRoleAssignment(
  accessToken: string,
  assignmentId: string
): Promise<void> {
  await authApiFetchResponse(
    getAuthConfig(),
    `/auth/admin/role-assignments/${encodeURIComponent(assignmentId)}`,
    { accessToken, method: "DELETE" }
  );
}

export async function readAdminPerson(accessToken: string, userId: string) {
  const { data } = await authAdminReadPerson({
    client: await requestApiClient(getAuthConfig(), { accessToken }),
    path: { user_id: userId },
    validator: { response: adminPersonDetailSchema },
  });
  return data;
}

export async function listHrEmployers(accessToken: string) {
  const client = await requestApiClient(getAuthConfig(), { accessToken });
  const employers: AdminOrganisationOption[] = [];
  for (let page = 1; ; page++) {
    const { data: read } = await authAdminListOrganisations({
      client,
      query: { page, size: 100 },
      validator: { response: paginatedResponseAdminOrganisationOptionSchema },
    });
    employers.push(...read.data);
    if (!read.data.length || employers.length >= read.count) return employers;
  }
}

export async function appointFirstHrAdmin(
  accessToken: string,
  org: string,
  userId: string
) {
  const { data } = await authAdminAppointFirstHrAdmin({
    body: { user_id: userId },
    client: await requestApiClient(getAuthConfig(), { accessToken }),
    path: { organisation_id: org },
    validator: { response: userRoleAssignmentPublicSchema },
  });
  return data;
}
