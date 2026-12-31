export type {
  MessageResponse,
  SessionAccessTokenResponse,
  SessionLoginResponse,
  Token,
  UserPublic,
} from "@barrelsgd/auth";
export { AuthApiError, isAuthApiError } from "@barrelsgd/auth";

import { passwordResetResponseSchema } from "@barrelsgd/api-client";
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
  readSessionCookie as _readSessionCookie,
  refreshSession as _refreshSession,
  releaseSession as _releaseSession,
  requestPasswordRecovery as _requestPasswordRecovery,
  signOutOfBrowser as _signOutOfBrowser,
  writeSessionCookie as _writeSessionCookie,
  authApiFetch,
  endReplacedSession,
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

/** Whether this browser's sign-in and its apps have ended, by the API's own answer. */
export async function endedOnThisDevice(
  sessionToken: string
): Promise<boolean> {
  return (await _signOutOfBrowser(getAuthConfig(), sessionToken)).ended;
}

/** The same person signs in again: only this browser's account sign-in is let go. */
export async function releaseSession(sessionToken: string): Promise<void> {
  await _releaseSession(getAuthConfig(), sessionToken);
}

/**
 * Signs this browser out for somebody else who signs in next. False, with the cookie
 * kept for another try, when nobody confirmed that the apps in it are signed out.
 */
export async function clearForNextPerson(): Promise<boolean> {
  const sessionToken = await readSessionCookie();
  if (sessionToken) {
    const signOut = await _signOutOfBrowser(getAuthConfig(), sessionToken);
    if (!signOut.ended) {
      reportError(signOut.error, "auth-sign-out");
      return false;
    }
  }
  await clearSessionCookie();
  return true;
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
 * opened (ADR-0086). Everyday apps of the same person stay open and end with the new
 * sign-in; another person's end now.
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
  const end = () => endReplacedSession(getAuthConfig(), replaced, sessionToken);
  await end()
    .catch(end)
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

/** An API from before the update answers the message only (auth goes live first). */
const resetResponseSchema = passwordResetResponseSchema.partial({
  email: true,
  password_ready: true,
});

/** Set a new password with the emailed link. It signs nobody in. */
export async function resetPassword(input: {
  token: string;
  newPassword: string;
}) {
  return await authApiFetch(
    getAuthConfig(),
    "/auth/password/reset",
    resetResponseSchema,
    {
      body: { new_password: input.newPassword, token: input.token },
      method: "POST",
    }
  );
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
