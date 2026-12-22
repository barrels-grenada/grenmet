import "server-only";
import type { PushAgentPairingCodeCreate } from "@barrelsgd/api-client";
import {
  organisationAdminListPublicSchema,
  pushAgentDeviceListPublicSchema,
  pushAgentDevicePublicSchema,
  pushAgentPairingCodeCreatedSchema,
  pushAgentPairingCodeListPublicSchema,
  pushAgentPairingCodePublicSchema,
} from "@barrelsgd/api-client";
import { authApiFetch } from "@barrelsgd/auth/server";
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

/** Needs `organisations.push_agents.read`. Never returns a code. */
export function listUnusedCodes(accessToken: string, organisationId: string) {
  const params = new URLSearchParams({
    organisation_id: organisationId,
    page: "1",
    size: String(DEVICES_PAGE_SIZE),
  });
  return authApiFetch(
    getAuthConfig(),
    `/organisations/admin/push-agents/pairing-codes?${params}`,
    pushAgentPairingCodeListPublicSchema,
    { accessToken }
  );
}

/** Needs `organisations.push_agents.revoke` and a step-up. 410 when it had ended. */
export function cancelPairingCode(accessToken: string, codeId: string) {
  return authApiFetch(
    getAuthConfig(),
    `/organisations/admin/push-agents/pairing-codes/${encodeURIComponent(codeId)}/cancel`,
    pushAgentPairingCodePublicSchema,
    { accessToken, method: "POST" }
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
