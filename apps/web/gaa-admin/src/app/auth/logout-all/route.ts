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

  if (sessionToken) {
    try {
      await logoutAllSessions(sessionToken);
    } catch {
      // Clearing the local cookie still signs the browser out when the session
      // has already expired or been revoked upstream.
    }
  }

  const response = request.headers.get("accept")?.includes("text/html")
    ? NextResponse.redirect(getSignedOutUrl({ all: true }), 303)
    : NextResponse.json({ ok: true });
  clearSessionCookieOnResponse(response);
  return response;
}
