import "server-only";

import { isAuthApiError } from "@barrelsgd/auth";
import {
  exchangeSessionForAccessToken,
  readSessionCookie,
} from "@barrelsgd/auth/server";
import { redirect } from "next/navigation";
import { cache } from "react";
import { getAuthConfig } from "@/lib/auth-config";

export interface OpsSession {
  accessToken: string;
  email: string;
  name: string;
  userId: string;
}

/**
 * The signed-in person, decided on the server for every request. The cookie
 * check in `proxy.ts` is routing only; FastAPI re-checks the token, the
 * organisation membership and the `opspicture` entitlement on every call.
 */
export const getSession = cache(() => readSession(false));

/**
 * The same for a read the page makes by the clock. Nobody has to be there for it, so it
 * is no activity and the page still locks (ADR-0086).
 */
export const getSessionForPoll = () => readSession(true);

async function readSession(background: boolean): Promise<OpsSession | null> {
  const config = getAuthConfig();
  const sessionToken = await readSessionCookie(config);
  if (!sessionToken) return null;
  try {
    const { access_token, user } = await exchangeSessionForAccessToken(
      config,
      sessionToken,
      { background }
    );
    if (!user.is_active) return null;
    return {
      accessToken: access_token,
      email: user.email,
      name: user.full_name || user.email,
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
}

/** For pages: send signed-out visitors to sign in, hand back the session otherwise. */
export async function requireSession(returnTo = "/"): Promise<OpsSession> {
  const session = await getSession();
  if (!session) {
    redirect(`/signin?${new URLSearchParams({ returnTo })}`);
  }
  return session;
}
