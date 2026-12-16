import "server-only";

import {
  myMembershipPublicSchema,
  opsPictureSchema,
} from "@barrelsgd/api-client";
import { z } from "zod";
import { getAuthConfig } from "@/lib/auth-config";

const TIMEOUT_MS = 10_000;

export class OpsApiError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Request failed (${status})`);
    this.name = "OpsApiError";
    this.status = status;
  }
}

/**
 * Server-side GET with the person's token. The shared `authApiFetch` cannot add
 * the `X-Barrels-Organisation` header the picture route needs, so this is the
 * one place that does.
 */
async function get<T>(
  path: string,
  parser: { parse: (payload: unknown) => T },
  accessToken: string,
  organisationId?: string
): Promise<T> {
  const config = getAuthConfig();
  const headers = new Headers({
    accept: "application/json",
    authorization: `Bearer ${accessToken}`,
  });
  if (organisationId) headers.set("x-barrels-organisation", organisationId);
  const response = await fetch(
    `${config.authApiBaseUrl}${config.authApiPrefix}${path}`,
    {
      cache: "no-store",
      headers,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }
  );
  if (!response.ok) throw new OpsApiError(response.status);
  return parser.parse(await response.json());
}

/** The person's active organisation memberships (`GET /organisations/mine`). */
export function listMyMemberships(accessToken: string) {
  return get(
    "/organisations/mine",
    z.array(myMembershipPublicSchema),
    accessToken
  );
}

/** The organisation's operations picture (`GET /opspicture/org/picture`). */
export function getPicture(accessToken: string, organisationId: string) {
  return get(
    "/opspicture/org/picture",
    opsPictureSchema,
    accessToken,
    organisationId
  );
}
