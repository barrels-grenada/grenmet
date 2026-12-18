import { isSameOrigin } from "@barrelsgd/auth/server";
import { NextResponse } from "next/server";
import { getSignedOutUrl } from "@/lib/auth-config";
import {
  clearSessionCookieOnResponse,
  logoutAllSessions,
  readSessionCookie,
} from "@/lib/server-session";

/** Ends every session for the account: this app, the others and auth itself. */
export async function POST(request: Request): Promise<NextResponse> {
  // A page on another *.barrels.gd host must not be able to sign a user out.
  if (!isSameOrigin(request.headers)) {
    return new NextResponse("This request did not come from this app.", {
      status: 403,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  const sessionToken = await readSessionCookie();

  // "All apps" is claimed only when the API confirmed it. On a failure (or no
  // cookie) the local cookie is still cleared, but auth's page must not say
  // everything is signed out while the account session may be live.
  let ended = false;
  if (sessionToken) {
    try {
      await logoutAllSessions(sessionToken);
      ended = true;
    } catch {
      // Handled below: no `all=1`.
    }
  }

  const response = request.headers.get("accept")?.includes("text/html")
    ? NextResponse.redirect(getSignedOutUrl({ all: ended }), 303)
    : NextResponse.json({ ok: true });
  clearSessionCookieOnResponse(response);
  return response;
}
