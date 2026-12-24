import "server-only";
import {
  authGetAccountSecurity,
  createClient,
  ResponseError,
} from "@barrelsgd/api-client";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

const API_PREFIX = /\/api\/v1(?=\/|$)/u;

/**
 * An isolated client per call keeps one person's token out of shared state.
 * Server code only: the token is the person's bearer token.
 */
export function accountApiClient(accessToken: string) {
  const config = getAuthConfig();
  const client = createClient({
    baseURL: config.authApiBaseUrl,
    headers: { Authorization: `Bearer ${accessToken}` },
    options: { cache: "no-store" },
  });
  client.interceptors.request.use((request) => ({
    ...request,
    url: request.url.replace(API_PREFIX, config.authApiPrefix),
    signal: AbortSignal.timeout(15_000),
  }));
  return client;
}

/** What "Confirm it's you" must ask this account for. */
export interface ConfirmProofNeeds {
  readonly hasPassword: boolean;
  readonly twoStep: boolean;
}

/** What the lookup of {@link confirmProofNeeds} gives; `null` when it failed. */
export type ConfirmProofLookup = ConfirmProofNeeds | "signed-out" | null;

/**
 * What "Confirm it's you" must ask this account for. When the lookup fails the
 * person is asked to try again, never guessed at; when the sign-in ended
 * meanwhile (401) the person is told that, and nothing is reported.
 */
export async function confirmProofNeeds(
  accessToken: string,
  area: "account-delete-proof" | "account-export-proof"
): Promise<ConfirmProofLookup> {
  try {
    const security = await authGetAccountSecurity({
      client: accountApiClient(accessToken),
    }).unwrap();
    return {
      hasPassword: security.has_password,
      twoStep: security.totp_enabled,
    };
  } catch (caught) {
    if (caught instanceof ResponseError && caught.status === 401) {
      return "signed-out";
    }
    reportError(caught, area);
    return null;
  }
}
