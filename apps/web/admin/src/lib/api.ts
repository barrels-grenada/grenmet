import "server-only";
import type {
  CarparkMemberAccessUpdate,
  CarparkMemberAdd,
  PlatformMemberAdd,
  PlatformMemberRemove,
  PlatformMemberRoleUpdate,
  PublicSiteCreate,
  PublicSiteUpdate,
  TicketingMemberAccessUpdate,
  TicketingMemberAdd,
} from "@barrelsgd/api-client";
import {
  apiKeyListPublicSchema,
  apiKeyPublicSchema,
  carparkAddParkingMember,
  carparkListParkingAccess,
  carparkMemberAccessPageSchema,
  carparkMemberAccessSchema,
  carparkSetParkingAccess,
  memberListPublicSchema,
  memberPublicSchema,
  organisationAdminDetailSchema,
  organisationAdminListPublicSchema,
  organisationsDecideJoinRequestAdmin,
  organisationsListJoinRequestsAdmin,
  organisationsListJoinRequestsAdminResponseSchema,
  paginatedResponseAuditEntryPublicSchema,
  publicSiteAdminSchema,
  publicSiteListPublicSchema,
  ticketingMemberAccessPageSchema,
  ticketingMemberAccessSchema,
} from "@barrelsgd/api-client";
import {
  authApiFetch,
  authApiFetchResponse,
  requestApiClient,
} from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";

export const ORGANISATIONS_PAGE_SIZE = 25;

export interface OrganisationFilters {
  kind?: string;
  page: number;
  q?: string;
  status?: string;
}

/** Superuser-only `GET /organisations` (apps/api/fastapi/src/organisations). */
export function listOrganisations(
  accessToken: string,
  filters: OrganisationFilters
) {
  const params = new URLSearchParams({
    page: String(filters.page),
    size: String(ORGANISATIONS_PAGE_SIZE),
  });
  if (filters.q) params.set("q", filters.q);
  if (filters.status) params.set("status", filters.status);
  if (filters.kind) params.set("kind", filters.kind);
  return authApiFetch(
    getAuthConfig(),
    `/organisations?${params}`,
    organisationAdminListPublicSchema,
    { accessToken }
  );
}

/** Every open request to join (`organisations.platform.read`). */
export async function listJoinRequests(accessToken: string) {
  const { data } = await organisationsListJoinRequestsAdmin({
    client: await requestApiClient(getAuthConfig(), { accessToken }),
    validator: { response: organisationsListJoinRequestsAdminResponseSchema },
  });
  return data;
}

/** Answer a request to join; needs a step-up, and accepting an authenticator. */
export async function decideJoinRequest(
  accessToken: string,
  requestId: string,
  accept: boolean
): Promise<void> {
  await organisationsDecideJoinRequestAdmin({
    body: { accept },
    client: await requestApiClient(getAuthConfig(), { accessToken }),
    path: { request_id: requestId },
  });
}

/** Superuser-only `GET /organisations/{id}`. */
export function getOrganisation(accessToken: string, organisationId: string) {
  return authApiFetch(
    getAuthConfig(),
    `/organisations/${encodeURIComponent(organisationId)}`,
    organisationAdminDetailSchema,
    { accessToken }
  );
}

export const MEMBERS_PAGE_SIZE = 50;
export const HISTORY_PAGE_SIZE = 20;

/** Superuser-only roster of any organisation. */
export function listOrganisationMembers(
  accessToken: string,
  organisationId: string
) {
  return authApiFetch(
    getAuthConfig(),
    `/organisations/${encodeURIComponent(organisationId)}/admin/members?size=${MEMBERS_PAGE_SIZE}`,
    memberListPublicSchema,
    { accessToken }
  );
}

/** Change history for an organisation (`/audit/platform_organisation/{id}`). */
export function getOrganisationHistory(
  accessToken: string,
  organisationId: string
) {
  return authApiFetch(
    getAuthConfig(),
    `/audit/platform_organisation/${encodeURIComponent(organisationId)}?size=${HISTORY_PAGE_SIZE}`,
    paginatedResponseAuditEntryPublicSchema,
    { accessToken }
  );
}

export interface OrganisationEdit {
  kind?: string;
  name?: string;
  slug?: string;
  status?: string;
}

/** Superuser-only `POST /organisations`. */
export function createOrganisation(
  accessToken: string,
  body: { kind: string; name: string; slug?: string }
) {
  return authApiFetch(
    getAuthConfig(),
    "/organisations",
    organisationAdminDetailSchema,
    { accessToken, method: "POST", body }
  );
}

/** Superuser-only `PATCH /organisations/{id}`. */
export function updateOrganisation(
  accessToken: string,
  organisationId: string,
  body: OrganisationEdit
) {
  return authApiFetch(
    getAuthConfig(),
    `/organisations/${encodeURIComponent(organisationId)}`,
    organisationAdminDetailSchema,
    { accessToken, method: "PATCH", body }
  );
}

/** Superuser-only verify or unverify; the reason lands in the history. */
export function decideVerification(
  accessToken: string,
  organisationId: string,
  decision: "verify" | "unverify",
  reason: string
) {
  return authApiFetch(
    getAuthConfig(),
    `/organisations/${encodeURIComponent(organisationId)}/${decision}`,
    organisationAdminDetailSchema,
    { accessToken, method: "POST", body: { reason } }
  );
}

/** Superuser-only `PUT /organisations/{id}/apps/{key}`. */
export function setAppEntitlement(
  accessToken: string,
  organisationId: string,
  appKey: string,
  enabled: boolean
) {
  return authApiFetch(
    getAuthConfig(),
    `/organisations/${encodeURIComponent(organisationId)}/apps/${encodeURIComponent(appKey)}`,
    organisationAdminDetailSchema,
    { accessToken, method: "PUT", body: { enabled } }
  );
}

/** Superuser-only `GET /organisations/admin/sites?organisation_id=`. */
export function listOrganisationSites(
  accessToken: string,
  organisationId: string
) {
  return authApiFetch(
    getAuthConfig(),
    `/organisations/admin/sites?organisation_id=${encodeURIComponent(organisationId)}`,
    publicSiteListPublicSchema,
    { accessToken }
  );
}

export const API_KEYS_PAGE_SIZE = 100;

/** Superuser-only `GET /organisations/admin/api-keys?organisation_id=`; never has secrets. */
export function listOrganisationApiKeys(
  accessToken: string,
  organisationId: string
) {
  return authApiFetch(
    getAuthConfig(),
    `/organisations/admin/api-keys?organisation_id=${encodeURIComponent(organisationId)}&size=${API_KEYS_PAGE_SIZE}`,
    apiKeyListPublicSchema,
    { accessToken }
  );
}

/** Superuser-only, idempotent `POST /organisations/admin/api-keys/{id}/revoke`. */
export function revokeApiKey(accessToken: string, keyId: string) {
  return authApiFetch(
    getAuthConfig(),
    `/organisations/admin/api-keys/${encodeURIComponent(keyId)}/revoke`,
    apiKeyPublicSchema,
    { accessToken, method: "POST" }
  );
}

/** Superuser-only `POST /organisations/admin/sites`; 503 without secret storage. */
export function createSite(accessToken: string, body: PublicSiteCreate) {
  return authApiFetch(
    getAuthConfig(),
    "/organisations/admin/sites",
    publicSiteAdminSchema,
    { accessToken, method: "POST", body }
  );
}

/** Superuser-only `PATCH /organisations/admin/sites/{id}`; only sent fields change. */
export function updateSite(
  accessToken: string,
  siteId: string,
  body: PublicSiteUpdate
) {
  return authApiFetch(
    getAuthConfig(),
    `/organisations/admin/sites/${encodeURIComponent(siteId)}`,
    publicSiteAdminSchema,
    { accessToken, method: "PATCH", body }
  );
}

function membersPath(organisationId: string): string {
  return `/organisations/${encodeURIComponent(organisationId)}/admin/members`;
}

/** Superuser-only, audited `POST /organisations/{id}/admin/members`. */
export function addOrganisationMember(
  accessToken: string,
  organisationId: string,
  body: PlatformMemberAdd
) {
  return authApiFetch(
    getAuthConfig(),
    membersPath(organisationId),
    memberPublicSchema,
    { accessToken, method: "POST", body }
  );
}

/** Superuser-only, audited `PATCH /organisations/{id}/admin/members/{membership}`. */
export function updateOrganisationMember(
  accessToken: string,
  organisationId: string,
  membershipId: string,
  body: PlatformMemberRoleUpdate
) {
  return authApiFetch(
    getAuthConfig(),
    `${membersPath(organisationId)}/${encodeURIComponent(membershipId)}`,
    memberPublicSchema,
    { accessToken, method: "PATCH", body }
  );
}

/** Superuser-only, audited `DELETE ...`; the reason travels in the body (204). */
export async function removeOrganisationMember(
  accessToken: string,
  organisationId: string,
  membershipId: string,
  body: PlatformMemberRemove
): Promise<void> {
  await authApiFetchResponse(
    getAuthConfig(),
    `${membersPath(organisationId)}/${encodeURIComponent(membershipId)}`,
    { accessToken, method: "DELETE", body }
  );
}

function printixPath(organisationId: string): string {
  return `/ticketing/admin/organisations/${encodeURIComponent(organisationId)}/members`;
}

/** Superuser-only roster of any organisation with each member's Printix access. */
export function listPrintixAccess(accessToken: string, organisationId: string) {
  return authApiFetch(
    getAuthConfig(),
    `${printixPath(organisationId)}?size=${MEMBERS_PAGE_SIZE}`,
    ticketingMemberAccessPageSchema,
    { accessToken }
  );
}

/** Superuser-only, audited `PUT /ticketing/admin/organisations/{id}/members/{membership}/access`. */
export function setPrintixAccess(
  accessToken: string,
  organisationId: string,
  membershipId: string,
  body: TicketingMemberAccessUpdate
) {
  return authApiFetch(
    getAuthConfig(),
    `${printixPath(organisationId)}/${encodeURIComponent(membershipId)}/access`,
    ticketingMemberAccessSchema,
    { accessToken, method: "PUT", body }
  );
}

/** Superuser-only, audited `POST /ticketing/admin/organisations/{id}/members`. */
export function addPrintixMember(
  accessToken: string,
  organisationId: string,
  body: TicketingMemberAdd
) {
  return authApiFetch(
    getAuthConfig(),
    printixPath(organisationId),
    ticketingMemberAccessSchema,
    { accessToken, method: "POST", body }
  );
}

/** Superuser-only: any organisation's members with what they may do in Parking. */
export async function listParkingAccess(
  accessToken: string,
  organisationId: string,
  page: number
) {
  const answer = await carparkListParkingAccess({
    client: await requestApiClient(getAuthConfig(), { accessToken }),
    path: { organisation_id: organisationId },
    query: { page, size: MEMBERS_PAGE_SIZE },
  }).unwrap();
  return carparkMemberAccessPageSchema.parse(answer);
}

/** Superuser-only, recorded in the organisation's history. */
export async function setParkingAccess(
  accessToken: string,
  organisationId: string,
  membershipId: string,
  body: CarparkMemberAccessUpdate
) {
  const answer = await carparkSetParkingAccess({
    client: await requestApiClient(getAuthConfig(), { accessToken }),
    path: { organisation_id: organisationId, membership_id: membershipId },
    body,
  }).unwrap();
  return carparkMemberAccessSchema.parse(answer);
}

/** Superuser-only, recorded in the organisation's history. */
export async function addParkingMember(
  accessToken: string,
  organisationId: string,
  body: CarparkMemberAdd
) {
  const answer = await carparkAddParkingMember({
    client: await requestApiClient(getAuthConfig(), { accessToken }),
    path: { organisation_id: organisationId },
    body,
  }).unwrap();
  return carparkMemberAccessSchema.parse(answer);
}
