import {
  clearSessionCookieOnResponse,
  logoutAllSessions,
  readSessionCookie,
} from "@barrelsgd/auth/server";
import { NextResponse } from "next/server";
import { getAuthConfig, getSignedOutUrl } from "@/lib/auth-config";

/**
 * Ends every app's session for this person (ADR-0017), then clears this app's
 * cookie and lands on auth's signed-out page. The redirect target is a fixed
 * URL from config, never from the request.
 */
export async function POST(): Promise<NextResponse> {
  const config = getAuthConfig();
  const sessionToken = await readSessionCookie(config);

  if (sessionToken) {
    try {
      await logoutAllSessions(config, sessionToken);
    } catch {
      // Clearing the local cookie still signs the browser out when the session
      // has already expired or been revoked upstream.
    }
  }

  const response = NextResponse.redirect(getSignedOutUrl({ all: true }), 303);
  clearSessionCookieOnResponse(config, response);
  return response;
}
