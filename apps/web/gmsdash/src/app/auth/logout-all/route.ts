import {
  clearSessionCookieOnResponse,
  isSameOrigin,
  logoutAllSessions,
  readSessionCookie,
} from "@barrelsgd/auth/server";
import { NextResponse } from "next/server";
import { getAuthConfig, getSignedOutUrl } from "@/lib/auth-config";

/** Ends every session for the account: this app, the others and auth itself. */
export async function POST(request: Request): Promise<NextResponse> {
  // A page on another *.barrels.gd host must not be able to sign a user out.
  if (!isSameOrigin(request.headers)) {
    return new NextResponse("This request did not come from this app.", {
      status: 403,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  const config = getAuthConfig();
  const sessionToken = await readSessionCookie(config);

  // "All apps" is claimed only when the API confirmed it. On a failure (or no
  // cookie) the local cookie is still cleared, but auth's page must not say
  // everything is signed out while the account session may be live.
  let ended = false;
  if (sessionToken) {
    try {
      await logoutAllSessions(config, sessionToken);
      ended = true;
    } catch {
      // Handled below: no `all=1`.
    }
  }

  const response = NextResponse.redirect(getSignedOutUrl({ all: ended }), 303);
  clearSessionCookieOnResponse(config, response);
  return response;
}
