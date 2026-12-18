import "server-only";
import type { SessionAccessTokenResponse } from "@barrelsgd/auth";
import { isAuthApiError } from "@barrelsgd/auth";
import {
  exchangeSessionForAccessToken,
  readSessionCookie,
} from "@barrelsgd/auth/server";
import { redirect } from "next/navigation";
import { cache } from "react";
import { getAuthConfig } from "@/lib/auth-config";

export interface AccountSession {
  accessToken: string;
  email: string;
  name: string | null;
  userId: string;
}

/**
 * The signed-in person, decided on the server for every request. The cookie
 * check in `proxy.ts` is routing only; FastAPI re-checks the app-scoped token
 * on every call that needs it.
 */
export const getSession = cache(async (): Promise<AccountSession | null> => {
  const config = getAuthConfig();
  const sessionToken = await readSessionCookie(config);
  if (!sessionToken) return null;
  try {
    const { access_token, user } = await exchangeSessionForAccessToken(
      config,
      sessionToken
    );
    if (!user.is_active) return null;
    return {
      accessToken: access_token,
      email: user.email,
      name: user.full_name || null,
      userId: user.id,
    };
  } catch (error) {
    // 401/403: the session ended or was revoked; signing in again explains why.
    if (
      isAuthApiError(error) &&
      (error.status === 401 || error.status === 403)
    ) {
      return null;
    }
    throw error;
  }
});

/** For pages: send signed-out visitors to sign in, hand back the session otherwise. */
export async function requireSession(returnTo = "/"): Promise<AccountSession> {
  const session = await getSession();
  if (!session) {
    redirect(`/signin?${new URLSearchParams({ returnTo })}`);
  }
  return session;
}

/**
 * The full sign-in response for the security pages: the current session's id
 * and two-step state, not only the person's details. Sends signed-out visitors
 * to sign in, and back to `returnTo` afterwards.
 */
export async function requireSessionDetails(
  returnTo: string
): Promise<SessionAccessTokenResponse> {
  const config = getAuthConfig();
  const sessionToken = await readSessionCookie(config);
  if (!sessionToken) redirect(`/signin?${new URLSearchParams({ returnTo })}`);
  try {
    return await exchangeSessionForAccessToken(config, sessionToken);
  } catch (error) {
    if (
      isAuthApiError(error) &&
      (error.status === 401 || error.status === 403)
    ) {
      redirect(`/signin?${new URLSearchParams({ returnTo })}`);
    }
    throw error;
  }
}
