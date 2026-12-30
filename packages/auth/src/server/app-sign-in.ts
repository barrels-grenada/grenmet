import "server-only";

import { sessionLoginResponseSchema } from "@barrelsgd/api-client";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import type { AuthConfig, SessionLoginResponse } from "../types";
import { isAuthApiError } from "../types";
import { noticeCookieName } from "./account-routes";
import { authApiFetch, writeSessionCookieOnResponse } from "./auth-api-fetch";
import { getRequestOrigin, getSafeLocalReturnTo } from "./auth-redirect";
import { isProductionRuntime } from "./env";
import { sessionAccountId } from "./session";

/**
 * Single sign-on through auth.barrels.gd (ADR-0017). Mount `startAppSignIn`
 * at `GET /auth/start` and `completeAppSignIn` at `GET /auth/callback`.
 */

const STATE_MAX_AGE_SECONDS = 10 * 60;
const STATE_BYTES = 24;

function stateCookieName(config: AuthConfig): string {
  return `${config.sessionCookieName}_sso`;
}

function stateCookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    maxAge,
    // Only the start and callback routes ever need it.
    path: "/auth",
    // Lax: the callback is a top-level navigation back from auth.
    sameSite: "lax" as const,
    secure: isProductionRuntime(),
  };
}

function newState(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(STATE_BYTES));
  return Buffer.from(bytes).toString("base64url");
}

function readStateCookie(
  config: AuthConfig,
  request: NextRequest
): { state: string; returnTo: string } | null {
  const value = request.cookies.get(stateCookieName(config))?.value ?? "";
  const dot = value.indexOf(".");
  if (dot <= 0) return null;
  let returnTo: string | null;
  try {
    returnTo = getSafeLocalReturnTo(decodeURIComponent(value.slice(dot + 1)));
  } catch {
    returnTo = null;
  }
  return { state: value.slice(0, dot), returnTo: returnTo ?? "/" };
}

function finish(
  config: AuthConfig,
  request: NextRequest,
  path: string
): NextResponse {
  const response = NextResponse.redirect(
    new URL(path, getRequestOrigin(request.headers))
  );
  response.cookies.set(stateCookieName(config), "", stateCookieOptions(0));
  // The callback URL carries a one-use code; never leak it onward.
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("Cache-Control", "no-store");
  return response;
}

const ACCOUNT_ID = /^[0-9a-f-]{36}$/iu;

/**
 * Remember where to come back to, then send the browser to auth's /continue. An
 * `account` in the address is the person expected back: auth asks who is signing
 * in when another account is signed in there.
 */
export function startAppSignIn(
  config: AuthConfig,
  request: NextRequest
): NextResponse {
  const returnTo =
    getSafeLocalReturnTo(request.nextUrl.searchParams.get("returnTo")) ?? "/";
  const state = newState();
  const target = new URL("/continue", config.authAppUrl);
  target.searchParams.set("app", config.appName);
  target.searchParams.set("state", state);
  const account = request.nextUrl.searchParams.get("account");
  if (account && ACCOUNT_ID.test(account)) {
    target.searchParams.set("account", account);
  }
  const response = NextResponse.redirect(target);
  response.cookies.set(
    stateCookieName(config),
    `${state}.${encodeURIComponent(returnTo)}`,
    stateCookieOptions(STATE_MAX_AGE_SECONDS)
  );
  response.headers.set("Cache-Control", "no-store");
  return response;
}

/**
 * For a link that names its person (`account`): straight to `returnTo` when this app is
 * already open for them, so that such a link leaves no second session and touches no
 * sign-in that another tab has begun. Null when a sign-in is needed, also when the auth
 * service can't say whose session it is.
 */
export async function keepAppSession(
  config: AuthConfig,
  request: NextRequest
): Promise<NextResponse | null> {
  const account = request.nextUrl.searchParams.get("account");
  const token = request.cookies.get(config.sessionCookieName)?.value;
  if (!(account && token)) return null;
  // In the background: comparing must not keep somebody else's session alive.
  const open = await sessionAccountId(config, token, {
    background: true,
  }).catch(() => null);
  if (open !== account) return null;
  const returnTo =
    getSafeLocalReturnTo(request.nextUrl.searchParams.get("returnTo")) ?? "/";
  const response = NextResponse.redirect(
    new URL(returnTo, getRequestOrigin(request.headers))
  );
  response.headers.set("Cache-Control", "no-store");
  return response;
}

/**
 * Check the state, redeem the one-use code with this app's client secret, set
 * this app's own session cookie and return to where sign-in started. Failures
 * land on `failurePath?sign_in=expired`.
 */
export async function completeAppSignIn(
  config: AuthConfig,
  request: NextRequest,
  input: {
    clientSecret: string;
    failurePath?: string;
    /** Show "signed in with your Barrels account" once (information sites). */
    notice?: boolean;
  }
): Promise<NextResponse> {
  const failure = `${input.failurePath ?? "/"}?sign_in=expired`;
  const code = request.nextUrl.searchParams.get("code");
  const state = request.nextUrl.searchParams.get("state");
  const stored = readStateCookie(config, request);
  if (!(code && state && stored) || stored.state !== state) {
    return finish(config, request, failure);
  }

  let session: SessionLoginResponse;
  try {
    session = await authApiFetch(
      config,
      `/auth/apps/${encodeURIComponent(config.appName)}/handoff/redeem`,
      sessionLoginResponseSchema,
      {
        body: { code, state, client_secret: input.clientSecret },
        method: "POST",
      }
    );
  } catch (error) {
    // Expired, reused or refused codes are expected; an outage is not.
    if (isAuthApiError(error) && error.status < 500) {
      return finish(config, request, failure);
    }
    throw error;
  }

  const response = finish(config, request, stored.returnTo);
  writeSessionCookieOnResponse(
    config,
    response,
    session.session_token,
    session.session_expires_at
  );
  if (input.notice) {
    response.cookies.set(noticeCookieName(config), "1", {
      ...stateCookieOptions(5 * 60),
      path: "/",
    });
  }
  return response;
}
