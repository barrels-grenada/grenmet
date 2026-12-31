import {
  clearSessionCookieOnResponse,
  getRequestOrigin,
  isSameOrigin,
  readSessionCookie,
  refuseSignOutOfOther,
  signOutOfBrowser,
} from "@barrelsgd/auth/server";
import { NextResponse } from "next/server";
import {
  getAuthConfig,
  getSignedOutUrl,
  getSignOutFailedUrl,
} from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

/**
 * Signs out of this device, every Barrels app included; other devices stay signed in.
 * The person stays in Bookings, on its public home (owner decision, 15 Dec 2026),
 * which never signs anyone in by itself. When the sign-out was not confirmed, auth's
 * page says so and offers it again. Without a session here, the same page tells whether
 * the browser is still signed in to Barrels.
 */
export async function POST(request: Request): Promise<NextResponse> {
  // A page on another *.barrels.gd host must not be able to sign a user out.
  if (!isSameOrigin(request.headers)) {
    return new NextResponse("Forbidden", { status: 403 });
  }
  const config = getAuthConfig();
  const refused = await refuseSignOutOfOther(config, request);
  if (refused) return refused;

  let landing: string | URL = new URL("/", getRequestOrigin(request.headers));
  const sessionToken = await readSessionCookie(config);
  if (sessionToken) {
    const signOut = await signOutOfBrowser(config, sessionToken);
    if (!signOut.ended) {
      reportError(signOut.error, "bookings-logout");
      landing = getSignOutFailedUrl();
    }
  } else {
    // Nothing was ended: Barrels itself can still be signed in, and auth's page says so.
    landing = getSignedOutUrl();
  }
  const response = NextResponse.redirect(landing, 303);
  clearSessionCookieOnResponse(config, response);
  return response;
}
