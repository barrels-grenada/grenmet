import { isAuthApiError } from "@barrelsgd/auth";
import {
  clearSessionCookieOnResponse,
  getRequestOrigin,
  logoutAllSessions,
  readSessionCookie,
} from "@barrelsgd/auth/server";
import { NextResponse } from "next/server";
import { getAuthConfig } from "@/lib/auth-config";
import {
  REAUTH_RETURN_FIELD,
  reauthReturnPath,
  SIGN_OUT_FAILED_NOTICE,
} from "@/lib/reauth";
import { reportError } from "@/lib/report-error";
import { isSameOrigin } from "@/lib/request-guards";

/** The posted form, or null for a body that is not one (the default page then). */
async function readForm(request: Request): Promise<FormData | null> {
  try {
    return await request.formData();
  } catch {
    return null;
  }
}

/**
 * A fresh sign-in before deleting the account (#2272). The API counts a
 * session's original sign-in, and a handoff from a live auth.barrels.gd session
 * keeps that time, so sending the person to /auth/start alone would hand the
 * same old sign-in back. Every session ends first (as "sign out everywhere"),
 * this app's cookie is cleared on the response, and sign-in starts again with
 * the page that asked as the way back: only an exact `REAUTH_RETURN_PATHS`
 * entry, else the delete page. Staff whose session lacks the authenticator check
 * use it too (#2366): the next sign-in asks for the authenticator again. If the
 * sessions could not be ended (other than an already-ended one), nothing is
 * cleared and the person goes back to that page with `?notice=sign-out-failed`
 * instead (#2365).
 */
export async function POST(request: Request): Promise<NextResponse> {
  // Only this host's own pages may sign everyone out: another
  // *.barrels.gd host is the same site and would carry the cookie.
  if (!isSameOrigin(request.headers)) {
    return new NextResponse("Forbidden", { status: 403 });
  }
  const returnTo = reauthReturnPath(
    (await readForm(request))?.get(REAUTH_RETURN_FIELD)
  );
  const config = getAuthConfig();
  // Not `request.url`: in a container that is the server's bind address.
  const origin = getRequestOrigin(request.headers);
  const sessionToken = await readSessionCookie(config);
  if (sessionToken) {
    try {
      await logoutAllSessions(config, sessionToken);
    } catch (error) {
      // An expired or revoked session (401) needs no ending. Anything else
      // (the API or the network failing) may leave the auth.barrels.gd
      // session alive, and sign-in would hand that old sign-in back and loop
      // (#2365): keep this session and say so on the page that asked.
      if (!(isAuthApiError(error) && error.status === 401)) {
        reportError(error, "account-reauth");
        const back = new URL(returnTo, origin);
        back.searchParams.set("notice", SIGN_OUT_FAILED_NOTICE);
        return NextResponse.redirect(back, 303);
      }
    }
  }
  const target = new URL("/auth/start", origin);
  target.searchParams.set("returnTo", returnTo);
  const response = NextResponse.redirect(target, 303);
  clearSessionCookieOnResponse(config, response);
  return response;
}
