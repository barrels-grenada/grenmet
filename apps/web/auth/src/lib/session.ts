export type { PasswordResetSignInResponse } from "@barrelsgd/api-client";
export type {
  MessageResponse,
  SessionAccessTokenResponse,
  SessionLoginResponse,
  Token,
  UserPublic,
} from "@barrelsgd/auth";
export { AuthApiError, isAuthApiError } from "@barrelsgd/auth";

import type { PasswordResetSignInResponse } from "@barrelsgd/api-client";
import { passwordResetSignInResponseSchema } from "@barrelsgd/api-client";
import type {
  MessageResponse,
  SessionAccessTokenResponse,
  SessionLoginResponse,
  Token,
} from "@barrelsgd/auth";
import {
  clearSessionCookie as _clearSessionCookie,
  createSession as _createSession,
  exchangeSessionForAccessToken as _exchangeSessionForAccessToken,
  loginWithPassword as _loginWithPassword,
  logoutAllSessions as _logoutAllSessions,
  logoutSession as _logoutSession,
  readSessionCookie as _readSessionCookie,
  refreshSession as _refreshSession,
  requestPasswordRecovery as _requestPasswordRecovery,
  resetPassword as _resetPassword,
  writeSessionCookie as _writeSessionCookie,
  authApiFetch,
} from "@barrelsgd/auth/server";
import { getAuthConfig } from "./auth-config";
import { reportError } from "./report-error";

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

export function refreshSession(
  sessionToken: string
): Promise<SessionLoginResponse> {
  return _refreshSession(getAuthConfig(), sessionToken);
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

/**
 * Puts a new sign-in in this browser. The one it replaces ends, with the staff apps it
 * opened (ADR-0086): nothing here could sign them out later.
 */
export async function writeSessionCookie(
  sessionToken: string,
  sessionExpiresAt: string
): Promise<void> {
  const replaced = await readSessionCookie();
  await _writeSessionCookie(getAuthConfig(), sessionToken, sessionExpiresAt);
  if (!replaced || replaced === sessionToken) return;
  // The new sign-in stands whatever comes of this. Its secret is gone from the browser
  // now, so a failure is tried once more and then reported.
  await logoutSession(replaced)
    .catch(() => logoutSession(replaced))
    .catch((error: unknown) => reportError(error, "replaced-sign-in"));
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

export function resetPassword(input: {
  token: string;
  newPassword: string;
}): Promise<MessageResponse> {
  return _resetPassword(getAuthConfig(), input);
}

// ---------------------------------------------------------------------------
// OAuth2 bearer token (machine / API consumers)
// ---------------------------------------------------------------------------

export function loginWithPassword(input: {
  username: string;
  password: string;
  totpCode?: string;
}): Promise<Token> {
  return _loginWithPassword(getAuthConfig(), input);
}
