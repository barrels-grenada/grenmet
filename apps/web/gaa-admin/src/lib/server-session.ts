import "server-only";

import {
  authGetEffectiveAccess,
  effectiveAccessSchema,
} from "@barrelsgd/api-client";
import {
  authApiFetch as _authApiFetch,
  clearSessionCookieOnResponse as _clearSessionCookieOnResponse,
  exchangeSessionForAccessToken as _exchangeSessionForAccessToken,
  logoutSession as _logoutSession,
  readSessionCookie as _readSessionCookie,
  releaseSession as _releaseSession,
  requestApiClient,
} from "@barrelsgd/auth/server";
import { cookies } from "next/headers";
import type { NextResponse } from "next/server";
import { cache } from "react";
import { getAuthConfig } from "@/lib/auth-config";
import { BACKGROUND_REFRESH_COOKIE } from "@/lib/background-request";

export type {
  SessionAccessTokenResponse,
  SessionPublic,
  SessionUserPublic,
} from "@barrelsgd/auth";
export { AuthApiError, isAuthApiError } from "@barrelsgd/auth";

interface ResponseParser<T> {
  parse: (payload: unknown) => T;
}

export function clearSessionCookieOnResponse(response: NextResponse): void {
  _clearSessionCookieOnResponse(getAuthConfig(), response);
}

/** Whether the page renders itself again on a timer (`LiveRefresh`). */
export async function isBackgroundRender(): Promise<boolean> {
  try {
    return (await cookies()).get(BACKGROUND_REFRESH_COOKIE)?.value === "1";
  } catch {
    // Outside a request (a build, a script): nothing to read, count it as activity.
    return false;
  }
}

export const readSessionCookie = cache(
  (): Promise<string | null> => _readSessionCookie(getAuthConfig())
);

export function authApiFetch<T>(
  path: string,
  parser: ResponseParser<T>,
  init: Omit<RequestInit, "body" | "headers"> & {
    body?: unknown;
    accessToken?: string;
  } = {}
): Promise<T> {
  return _authApiFetch<T>(getAuthConfig(), path, parser, init);
}

/** The rights the signed-in person holds now. */
export async function readMyAccess(accessToken: string) {
  const client = await requestApiClient(getAuthConfig(), { accessToken });
  return effectiveAccessSchema.parse(
    await authGetEffectiveAccess({ client }).unwrap()
  );
}

/**
 * Exchanges the session for an access token. A render that the page started itself
 * (`LiveRefresh`, flagged by the `BACKGROUND_REFRESH_COOKIE`) or a poll the proxy
 * recognised (`background`) does not count as activity for the idle timeout (#2915).
 * The cookie is the browser's to set, so it can only shorten a session.
 */
export const exchangeSessionForAccessToken = cache(
  async (sessionToken: string, background = false) =>
    _exchangeSessionForAccessToken(getAuthConfig(), sessionToken, {
      background: background || (await isBackgroundRender()),
    })
);

/** For a session that no longer works: the person's other everyday apps stay open. */
export function releaseSession(sessionToken: string): Promise<void> {
  return _releaseSession(getAuthConfig(), sessionToken);
}

export function logoutSession(sessionToken: string): Promise<void> {
  return _logoutSession(getAuthConfig(), sessionToken);
}
