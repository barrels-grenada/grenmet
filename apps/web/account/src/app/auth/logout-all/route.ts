import {
  clearSessionCookieOnResponse,
  logoutAllSessions,
  readSessionCookie,
} from "@barrelsgd/auth/server";
import { NextResponse } from "next/server";
import { getAuthConfig, getSignedOutUrl } from "@/lib/auth-config";
import { isSameOrigin } from "@/lib/request-guards";

/**
 * Ends every app's session for this person (ADR-0017), then clears this app's
 * cookie and lands on auth's signed-out page. The redirect target is a fixed
 * URL from config, never from the request.
 */
export async function POST(request: Request): Promise<NextResponse> {
  // Only this host's own pages may sign everyone out (same-site hosts share cookies).
  if (!isSameOrigin(request.headers)) {
    return new NextResponse("Forbidden", { status: 403 });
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
