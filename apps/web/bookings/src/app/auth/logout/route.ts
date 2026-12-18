import {
  clearSessionCookieOnResponse,
  getRequestOrigin,
  isSameOrigin,
  logoutSession,
  readSessionCookie,
} from "@barrelsgd/auth/server";
import { NextResponse } from "next/server";
import { getAuthConfig } from "@/lib/auth-config";

/**
 * Ends this app's session only; the account and other apps stay signed in. The
 * person stays in Bookings, on its public home (owner decision, 15 Dec 2026):
 * the home never signs anyone in by itself, so the live account session does not
 * bring them straight back.
 */
export async function POST(request: Request): Promise<NextResponse> {
  // A page on another *.barrels.gd host must not be able to sign a user out.
  if (!isSameOrigin(request.headers)) {
    return new NextResponse("Forbidden", { status: 403 });
  }
  const config = getAuthConfig();
  const sessionToken = await readSessionCookie(config);

  if (sessionToken) {
    try {
      await logoutSession(config, sessionToken);
    } catch {
      // Clearing the local cookie still signs the browser out when the session
      // has already expired or been revoked upstream.
    }
  }

  const response = NextResponse.redirect(
    new URL("/", getRequestOrigin(request.headers)),
    303
  );
  clearSessionCookieOnResponse(config, response);
  return response;
}
