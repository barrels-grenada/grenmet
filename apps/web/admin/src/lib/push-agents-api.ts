import "server-only";
import type { PushAgentPairingCodeCreate } from "@barrelsgd/api-client";
import {
  organisationAdminListPublicSchema,
  organisationsCancelPushAgentPairingCode,
  organisationsListPushAgentPairingCodes,
  pushAgentDeviceListPublicSchema,
  pushAgentDevicePublicSchema,
  pushAgentPairingCodeCancelledSchema,
  pushAgentPairingCodeCreatedSchema,
  pushAgentPairingCodeListPublicSchema,
} from "@barrelsgd/api-client";
import { authApiFetch, requestApiClient } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { DEVICES_PAGE_SIZE } from "@/lib/push-agents";

// The control-plane routes of `organisations/push_agents_router.py`.

/** The API's largest page, so the picker holds every organisation. */
const PICKER_SIZE = 1000;

/** Needs `organisations.platform.read`. */
export function listDeviceOrganisations(accessToken: string) {
  return authApiFetch(
    getAuthConfig(),
    `/organisations?page=1&size=${PICKER_SIZE}`,
    organisationAdminListPublicSchema,
    { accessToken }
  );
}

/** Needs `organisations.push_agents.read`. Never returns a token. */
export function listDevices(
  accessToken: string,
  organisationId: string,
  page: number
) {
  const params = new URLSearchParams({
    organisation_id: organisationId,
    page: String(page),
    size: String(DEVICES_PAGE_SIZE),
  });
  return authApiFetch(
    getAuthConfig(),
    `/organisations/admin/push-agents?${params}`,
    pushAgentDeviceListPublicSchema,
    { accessToken }
  );
}

export async function listUnusedCodes(
  accessToken: string,
  organisationId: string,
  page: number
) {
  const { data } = await organisationsListPushAgentPairingCodes({
    client: await requestApiClient(getAuthConfig(), { accessToken }),
    query: { organisation_id: organisationId, page, size: DEVICES_PAGE_SIZE },
    validator: { response: pushAgentPairingCodeListPublicSchema },
  });
  return data;
}

export async function cancelPairingCode(accessToken: string, codeId: string) {
  const { data } = await organisationsCancelPushAgentPairingCode({
    client: await requestApiClient(getAuthConfig(), { accessToken }),
    path: { code_id: codeId },
    validator: { response: pushAgentPairingCodeCancelledSchema },
  });
  return data;
}

/** Needs `organisations.push_agents.pair` and a step-up. The code comes back once. */
export function createPairingCode(
  accessToken: string,
  body: PushAgentPairingCodeCreate
) {
  return authApiFetch(
    getAuthConfig(),
    "/organisations/admin/push-agents/pairing-codes",
    pushAgentPairingCodeCreatedSchema,
    { accessToken, method: "POST", body }
  );
}

/** Needs `organisations.push_agents.revoke` and a step-up. Idempotent. */
export function revokeDevice(accessToken: string, deviceId: string) {
  return authApiFetch(
    getAuthConfig(),
    `/organisations/admin/push-agents/${encodeURIComponent(deviceId)}/revoke`,
    pushAgentDevicePublicSchema,
    { accessToken, method: "POST" }
  );
}
