import "server-only";

import {
  authGetEffectiveAccess,
  effectiveAccessSchema,
} from "@barrelsgd/api-client";
import {
  exchangeSessionForAccessToken as exchange,
  readSessionCookie as readCookie,
  requestApiClient,
} from "@barrelsgd/auth/server";
import { cookies } from "next/headers";
import { cache } from "react";
import { getAuthConfig } from "@/lib/auth-config";
import { BACKGROUND_REFRESH_COOKIE } from "@/lib/background-request";

const TIMEOUT_MS = 10_000;
/** A menu must not wait long for entries that may not even be there. */
const MENU_TIMEOUT_MS = 1500;

/** Whether the page renders itself again on a timer (`LiveRefresh`). */
export async function isBackgroundRender(): Promise<boolean> {
  try {
    return (await cookies()).get(BACKGROUND_REFRESH_COOKIE)?.value === "1";
  } catch {
    // Outside a request (a build, a test): nothing to read, so it is activity.
    return false;
  }
}

export const readSessionCookie = cache(() => readCookie(getAuthConfig()));

/**
 * The session's access token and its person, asked for once per request. A render that
 * `LiveRefresh` started and a poll (`background`) are no activity (#2915). The cookie is
 * the browser's to set, so it can only shorten a session.
 */
export const exchangeSessionForAccessToken = cache(
  async (sessionToken: string, background: boolean) =>
    exchange(getAuthConfig(), sessionToken, {
      background: background || (await isBackgroundRender()),
    })
);

/** A generated client that reads as the signed-in person, for this request only. */
export async function serviceClient() {
  const secret = await readSessionCookie();
  if (!secret) throw new Error("Sign in to read this page");
  const { access_token } = await exchangeSessionForAccessToken(secret, false);
  return requestApiClient(getAuthConfig(), {
    accessToken: access_token,
    background: await isBackgroundRender(),
    timeoutMs: TIMEOUT_MS,
  });
}

/** The rights the signed-in person holds now, for a menu: every page asks the API itself. */
export async function readMyAccess(accessToken: string) {
  const client = await requestApiClient(getAuthConfig(), {
    accessToken,
    background: await isBackgroundRender(),
    timeoutMs: MENU_TIMEOUT_MS,
  });
  return effectiveAccessSchema.parse(
    await authGetEffectiveAccess({ client }).unwrap()
  );
}
