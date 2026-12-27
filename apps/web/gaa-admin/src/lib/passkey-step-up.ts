import "server-only";

import {
  stepUpPublicSchema,
  stepUpRequestCreatedSchema,
} from "@barrelsgd/api-client";
import { getAuthConfig } from "@/lib/auth-config";
import type { PasskeyStepUpAction } from "@/lib/passkey-step-up-shared";
import {
  authApiFetch,
  exchangeSessionForAccessToken,
  readSessionCookie,
} from "@/lib/server-session";

/**
 * Passkey step-up of a GMS portal session (#4185), the flow the admin console uses
 * (ADR-0082 decision 6): the API makes a single-use five minute request for this
 * session, the auth site runs the passkey ceremony, and the session redeems the
 * request once. Nothing about the ceremony passes through this app.
 */

/** `__Host-`: Secure, path /, no Domain, so no sibling host can set or shadow it. */
export const PASSKEY_REQUEST_COOKIE = "__Host-gaa_admin_passkey_step_up";
export const PASSKEY_REQUEST_SECONDS = 5 * 60;

/** The access token and its person, or null when signed out or the session ended. */
export async function sessionAccess() {
  const sessionToken = await readSessionCookie();
  if (!sessionToken) {
    return null;
  }
  try {
    return await exchangeSessionForAccessToken(sessionToken);
  } catch {
    return null;
  }
}

/** The session's access token, or null when signed out or the session ended. */
export async function sessionAccessToken(): Promise<string | null> {
  return (await sessionAccess())?.access_token ?? null;
}

/** Asks for a passkey step-up of this session (`POST /auth/passkeys/step-up/requests`). */
export function createPasskeyStepUpRequest(
  accessToken: string,
  action: PasskeyStepUpAction
) {
  return authApiFetch(
    "/auth/passkeys/step-up/requests",
    stepUpRequestCreatedSchema,
    {
      accessToken,
      method: "POST",
      body: { action },
    }
  );
}

/** Redeems a request the auth site verified (`POST /auth/passkeys/step-up/redeem`). */
export function redeemPasskeyStepUp(accessToken: string, requestId: string) {
  return authApiFetch("/auth/passkeys/step-up/redeem", stepUpPublicSchema, {
    accessToken,
    method: "POST",
    body: { request_id: requestId },
  });
}

/** The auth page address, only when it is on the auth site this app signs in with. */
export function authPageUrl(authUrl: string, requestId: string): string | null {
  try {
    const page = new URL(authUrl);
    if (page.origin !== new URL(getAuthConfig().authAppUrl).origin) {
      return null;
    }
    page.hash = `request=${encodeURIComponent(requestId)}`;
    return page.toString();
  } catch {
    return null;
  }
}
