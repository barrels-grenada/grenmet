import {
  effectiveAccessSchema,
  messageSchema,
  sessionAccessTokenResponseSchema,
  sessionLoginResponseSchema,
  sessionStatePublicSchema,
  tokenSchema,
} from "@barrelsgd/api-client";
import type {
  AuthConfig,
  EffectiveAccess,
  MessageResponse,
  SessionAccessTokenResponse,
  SessionLoginResponse,
  SessionState,
  Token,
} from "../types";
import { isAuthApiError } from "../types";
import {
  authApiFetch,
  authApiFormFetch,
  readSessionCookie,
} from "./auth-api-fetch";

/**
 * `background`: a poll nobody is looking at (the notification bell). The session is
 * still checked, but the request does not count as activity, so polling cannot keep
 * it alive past its idle timeout.
 */
export function exchangeSessionForAccessToken(
  config: AuthConfig,
  sessionToken: string,
  options: { background?: boolean } = {}
): Promise<SessionAccessTokenResponse> {
  return authApiFetch<SessionAccessTokenResponse>(
    config,
    "/auth/sessions/access-token",
    sessionAccessTokenResponseSchema,
    {
      background: options.background,
      body: { session_token: sessionToken },
      method: "POST",
    }
  );
}

/**
 * Whose session this app's cookie holds and whether it is locked. Null when there
 * is none or it has ended. Asking is no activity.
 */
export async function readSessionState(
  config: AuthConfig
): Promise<SessionState | null> {
  const sessionToken = await readSessionCookie(config);
  if (!sessionToken) return null;
  try {
    return await authApiFetch(
      config,
      "/auth/sessions/state",
      sessionStatePublicSchema,
      { body: { session_token: sessionToken }, method: "POST" }
    );
  } catch (error) {
    if (isAuthApiError(error) && error.status < 500) return null;
    throw error;
  }
}

/** The session has ended (401), or the cookie does not hold one (422). */
const NO_SESSION = new Set([401, 422]);

/**
 * The id of the account that a session belongs to; null when it has ended.
 * Throws when the auth service can't say. With `background` the look-up does not
 * count as activity of that account.
 */
export async function sessionAccountId(
  config: AuthConfig,
  sessionToken: string,
  options: { background?: boolean } = {}
): Promise<string | null> {
  try {
    const { user } = await exchangeSessionForAccessToken(
      config,
      sessionToken,
      options
    );
    return user.id;
  } catch (error) {
    if (isAuthApiError(error) && NO_SESSION.has(error.status)) return null;
    throw error;
  }
}

/**
 * For a press on "Sign out": ends the account session and every app the person
 * opened in this browser. Their other devices stay signed in (ADR-0086).
 */
export async function logoutSession(
  config: AuthConfig,
  sessionToken: string
): Promise<void> {
  await authApiFetch(config, "/auth/sessions/logout", messageSchema, {
    body: { session_token: sessionToken, this_device: true },
    method: "POST",
  });
}

/**
 * The cookie holds nothing that can be a session secret. The API answers 200 for a session
 * that has ended or that it does not know, so any other status, a 404 from the proxy during
 * a deploy included, means that nobody confirmed the sign-out.
 */
const NO_SESSION_SECRET = 422;
const QUICK_FAILURE_MS = 2000;

export type SignOutOfBrowser =
  | { readonly ended: true }
  | { readonly ended: false; readonly error: unknown };

/**
 * `logoutSession` for a route that tells the person when it did not work: an unanswered
 * sign-out leaves the other apps of this browser open for the next person. A quick
 * failure is tried once more; after a slow one the person has waited long enough.
 */
export async function signOutOfBrowser(
  config: AuthConfig,
  sessionToken: string
): Promise<SignOutOfBrowser> {
  const startedAt = Date.now();
  const end = () => logoutSession(config, sessionToken);
  try {
    await end().catch((error: unknown) => {
      if (Date.now() - startedAt > QUICK_FAILURE_MS) throw error;
      return end();
    });
    return { ended: true };
  } catch (error) {
    if (isAuthApiError(error) && error.status === NO_SESSION_SECRET) {
      return { ended: true };
    }
    return { ended: false, error };
  }
}

/**
 * For a session that an app lets go itself (it no longer works, or the same person is
 * about to sign in again). Nobody pressed "Sign out", so the person's other everyday
 * apps in this browser stay open.
 */
export async function releaseSession(
  config: AuthConfig,
  sessionToken: string
): Promise<void> {
  await authApiFetch(config, "/auth/sessions/logout", messageSchema, {
    body: { session_token: sessionToken },
    method: "POST",
  });
}

/**
 * For the account session that a new sign-in took the place of in this browser. The
 * API keeps the same person's everyday apps with the new sign-in, and ends everything
 * of another person.
 */
export async function endReplacedSession(
  config: AuthConfig,
  sessionToken: string,
  nextSessionToken: string
): Promise<void> {
  await authApiFetch(config, "/auth/sessions/logout", messageSchema, {
    body: { next_session_token: nextSessionToken, session_token: sessionToken },
    method: "POST",
  });
}

export async function logoutAllSessions(
  config: AuthConfig,
  sessionToken: string
): Promise<void> {
  await authApiFetch(config, "/auth/sessions/logout-all", messageSchema, {
    body: { session_token: sessionToken },
    method: "POST",
  });
}

export function createSession(
  config: AuthConfig,
  input: {
    email: string;
    password: string;
    totpCode?: string;
    appName?: string | null;
    clientType?: string;
  }
): Promise<SessionLoginResponse> {
  return authApiFetch(config, "/auth/sessions", sessionLoginResponseSchema, {
    body: {
      email: input.email,
      password: input.password,
      totp_code: input.totpCode ?? null,
      client_type: input.clientType ?? "web",
      app_name: input.appName ?? null,
    },
    method: "POST",
  });
}

export function refreshSession(
  config: AuthConfig,
  sessionToken: string
): Promise<SessionLoginResponse> {
  return authApiFetch(
    config,
    "/auth/sessions/refresh",
    sessionLoginResponseSchema,
    {
      body: { session_token: sessionToken },
      method: "POST",
    }
  );
}

/**
 * Trigger a password-recovery email.
 * Maps to POST /auth/password/recovery with body { email }.
 */
export function requestPasswordRecovery(
  config: AuthConfig,
  email: string
): Promise<MessageResponse> {
  return authApiFetch(config, "/auth/password/recovery", messageSchema, {
    body: { email },
    method: "POST",
  });
}

/**
 * Complete a password reset using the token from the recovery email.
 * Maps to POST /auth/password/reset with body { token, new_password }.
 */
export function resetPassword(
  config: AuthConfig,
  input: { token: string; newPassword: string }
): Promise<MessageResponse> {
  return authApiFetch(config, "/auth/password/reset", messageSchema, {
    body: { token: input.token, new_password: input.newPassword },
    method: "POST",
  });
}

/**
 * OAuth2 password grant — returns a short-lived bearer token.
 * Maps to POST /auth/token (application/x-www-form-urlencoded).
 * Use the session flow for browser auth; this is for machine / API consumers.
 */
export function loginWithPassword(
  config: AuthConfig,
  input: { username: string; password: string }
): Promise<Token> {
  return authApiFormFetch(
    config,
    "/auth/token",
    {
      grant_type: "password",
      username: input.username,
      password: input.password,
    },
    tokenSchema
  );
}

export function getEffectiveAccess(
  config: AuthConfig,
  accessToken: string
): Promise<EffectiveAccess> {
  return authApiFetch(config, "/auth/access/me", effectiveAccessSchema, {
    accessToken,
  });
}
