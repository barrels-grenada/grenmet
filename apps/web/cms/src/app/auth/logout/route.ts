import {
  clearSessionCookieOnResponse,
  logoutSession,
  readSessionCookie,
  refuseSignOutOfOther,
} from "@barrelsgd/auth/server";
import { NextResponse } from "next/server";
import { getAuthConfig } from "../../../lib/auth-config";
import { isSameOrigin } from "../../../lib/request-guards";

/** Signs out of this device, every Barrels app included; other devices stay signed in. */
export async function POST(request: Request) {
  // A page on another *.barrels.gd host must not be able to sign a user out,
  // and a POST with no Origin is refused too.
  if (!isSameOrigin(request.headers))
    return new Response("Forbidden", { status: 403 });
  const config = getAuthConfig();
  const refused = await refuseSignOutOfOther(config, request);
  if (refused) return refused;
  const token = await readSessionCookie(config);
  if (token) {
    try {
      await logoutSession(config, token);
    } catch {
      /* Clear expired or revoked local sessions too. */
    }
  }
  // Not back to /signin: the live account session would sign this browser
  // straight in again (ADR-0017), so auth explains and offers the choice.
  const response = NextResponse.redirect(
    new URL("/signed-out", config.authAppUrl),
    303
  );
  clearSessionCookieOnResponse(config, response);
  return response;
}
