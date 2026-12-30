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
 * Signs out of this device, every Barrels app included; other devices stay signed in.
 * The person stays in Bookings, on its public home (owner decision, 15 Dec 2026),
 * which never signs anyone in by itself.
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
