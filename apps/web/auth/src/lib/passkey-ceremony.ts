import "server-only";

import { env } from "@/lib/env";
import { reportError } from "@/lib/report-error";
import {
  exchangeSessionForAccessToken,
  isAuthApiError,
  readSessionCookie,
} from "@/lib/session";

// Pieces shared by the passkey screens on the auth site (ADR-0082): the account
// session that is approving, the failure shape, and the server-only cookie that
// holds a ceremony token between "options" and "verify".

const UNAUTHORIZED = 401;
const SERVER_ERROR = 500;
const CEREMONY_SECONDS = 5 * 60;

export type CeremonyReason = "sign-in" | "failed" | "locked" | "unavailable";
export interface CeremonyFailure {
  ok: false;
  reason: CeremonyReason;
}

/** The signed-in account's id with an access token, or null when signed out. */
export async function accountSession(): Promise<{
  accessToken: string;
  id: string;
} | null> {
  const session = await readSessionCookie();
  if (!session) return null;
  try {
    const { access_token, user } = await exchangeSessionForAccessToken(session);
    return { accessToken: access_token, id: user.id };
  } catch (error) {
    if (isAuthApiError(error) && error.status === UNAUTHORIZED) return null;
    throw error;
  }
}

/** An access token for the signed-in account session, or null when signed out. */
export async function accountAccessToken(): Promise<string | null> {
  return (await accountSession())?.accessToken ?? null;
}

/** The failure for an API refusal; anything that is not an API error is rethrown. */
export function ceremonyFailure(error: unknown): CeremonyFailure {
  if (!isAuthApiError(error)) throw error;
  if (error.status === UNAUTHORIZED) return { ok: false, reason: "sign-in" };
  if (error.status === 429) return { ok: false, reason: "locked" };
  if (error.status === 403 || error.status === 404) {
    return { ok: false, reason: "unavailable" };
  }
  if (error.status >= SERVER_ERROR) reportError(error, "auth-passkey");
  return { ok: false, reason: "failed" };
}

/**
 * The cookie's name: `__Host-` in production, where it is Secure and has path `/`
 * and no Domain (a browser refuses the prefix without Secure, so not on http).
 */
export function ceremonyCookieName(name: string): string {
  return env.NODE_ENV === "production" ? `__Host-${name}` : name;
}

export function ceremonyCookieOptions() {
  return {
    httpOnly: true,
    maxAge: CEREMONY_SECONDS,
    path: "/",
    sameSite: "lax" as const,
    secure: env.NODE_ENV === "production",
  };
}

/**
 * Uses a ceremony cookie up. The delete must carry the attributes it was set with: a
 * `__Host-` cookie is ignored by a browser unless Secure and path `/` are present, so
 * a bare `delete(name)` would leave the token alive until its maxAge.
 */
export function deleteCeremonyCookie(
  store: { delete: (options: CookieDeletion) => unknown },
  name: string
): void {
  const { path, secure } = ceremonyCookieOptions();
  store.delete({ name: ceremonyCookieName(name), path, secure });
}

interface CookieDeletion {
  name: string;
  path: string;
  secure: boolean;
}
