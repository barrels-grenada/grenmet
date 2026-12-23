export type { PasswordResetSignInResponse } from "@barrelsgd/api-client";
export type {
  MessageResponse,
  SessionAccessTokenResponse,
  SessionLoginResponse,
} from "@barrelsgd/auth";
export { isAuthApiError } from "@barrelsgd/auth";

import type { PasswordResetSignInResponse } from "@barrelsgd/api-client";
import { passwordResetSignInResponseSchema } from "@barrelsgd/api-client";
import type {
  MessageResponse,
  SessionAccessTokenResponse,
  SessionLoginResponse,
} from "@barrelsgd/auth";
import {
  clearSessionCookie as _clearSessionCookie,
  createSession as _createSession,
  exchangeSessionForAccessToken as _exchangeSessionForAccessToken,
  logoutAllSessions as _logoutAllSessions,
  logoutSession as _logoutSession,
  readSessionCookie as _readSessionCookie,
  requestPasswordRecovery as _requestPasswordRecovery,
  writeSessionCookie as _writeSessionCookie,
  authApiFetch,
} from "@barrelsgd/auth/server";
import { getAuthConfig } from "./auth-config";

// ---------------------------------------------------------------------------
// Config-bound wrappers — keep the auth-app call-sites free of boilerplate.
// ---------------------------------------------------------------------------

export function createSession(input: {
  email: string;
  password: string;
  totpCode?: string;
  appName?: string | null;
  clientType?: string;
}): Promise<SessionLoginResponse> {
  return _createSession(getAuthConfig(), input);
}

export function exchangeSessionForAccessToken(
  sessionToken: string
): Promise<SessionAccessTokenResponse> {
  return _exchangeSessionForAccessToken(getAuthConfig(), sessionToken);
}

export function logoutSession(sessionToken: string): Promise<void> {
  return _logoutSession(getAuthConfig(), sessionToken);
}

export function logoutAllSessions(sessionToken: string): Promise<void> {
  return _logoutAllSessions(getAuthConfig(), sessionToken);
}

// ---------------------------------------------------------------------------
// Cookie helpers
// ---------------------------------------------------------------------------

export function readSessionCookie(): Promise<string | null> {
  return _readSessionCookie(getAuthConfig());
}

export function writeSessionCookie(
  sessionToken: string,
  sessionExpiresAt: string
): Promise<void> {
  return _writeSessionCookie(getAuthConfig(), sessionToken, sessionExpiresAt);
}

export function clearSessionCookie(): Promise<void> {
  return _clearSessionCookie(getAuthConfig());
}

// ---------------------------------------------------------------------------
// Password recovery & reset
// ---------------------------------------------------------------------------

export function requestPasswordRecovery(
  email: string
): Promise<MessageResponse> {
  return _requestPasswordRecovery(getAuthConfig(), email);
}

/** Reset the password and open a session in one step (#3085). */
export async function resetPasswordAndSignIn(input: {
  token: string;
  newPassword: string;
  totpCode?: string;
  appName?: string | null;
}): Promise<PasswordResetSignInResponse> {
  return await authApiFetch(
    getAuthConfig(),
    "/auth/password/reset/sign-in",
    passwordResetSignInResponseSchema,
    {
      body: {
        token: input.token,
        new_password: input.newPassword,
        totp_code: input.totpCode || null,
        client_type: "web",
        app_name: input.appName ?? null,
      },
      method: "POST",
    }
  );
}
