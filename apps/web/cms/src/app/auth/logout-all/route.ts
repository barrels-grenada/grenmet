import {
  clearSessionCookieOnResponse,
  logoutAllSessions,
  readSessionCookie,
} from "@barrelsgd/auth/server";
import { NextResponse } from "next/server";
import { getAuthConfig } from "../../../lib/auth-config";
import { isSameOrigin } from "../../../lib/request-guards";
export async function POST(request: Request) {
  // A page on another *.barrels.gd host must not be able to sign a user out,
  // and a POST with no Origin is refused too.
  if (!isSameOrigin(request.headers))
    return new Response("Forbidden", { status: 403 });
  const config = getAuthConfig();
  const token = await readSessionCookie(config);
  // "All apps" is claimed only when the API confirmed it. With no cookie or a
  // failed call the local cookie is still cleared, but auth's page must not say
  // every session ended while the account session may be live.
  let ended = false;
  if (token) {
    try {
      await logoutAllSessions(config, token);
      ended = true;
    } catch {
      /* Clear expired or revoked local sessions too. */
    }
  }
  // Not back to /signin: the live account session would sign this browser
  // straight in again (ADR-0017), so auth explains and offers the choice.
  const response = NextResponse.redirect(
    new URL(ended ? "/signed-out?all=1" : "/signed-out", config.authAppUrl),
    303
  );
  clearSessionCookieOnResponse(config, response);
  return response;
}
