import {
  clearSessionCookieOnResponse,
  isSameOrigin,
  readSessionCookie,
  refuseSignOutOfOther,
  signOutOfBrowser,
} from "@barrelsgd/auth/server";
import { NextResponse } from "next/server";
import { getAuthConfig, getSignedOutUrl } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

/**
 * Signs out of this device, every Barrels app included; other devices stay signed in.
 * Auth's page says what is left when the sign-out was not confirmed.
 */
export async function POST(request: Request): Promise<NextResponse> {
  // A page on another *.barrels.gd host must not be able to sign a user out.
  if (!isSameOrigin(request.headers)) {
    return new NextResponse("This request did not come from this app.", {
      status: 403,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  const config = getAuthConfig();
  const refused = await refuseSignOutOfOther(config, request);
  if (refused) return refused;
  const sessionToken = await readSessionCookie(config);

  if (sessionToken) {
    const signOut = await signOutOfBrowser(config, sessionToken);
    if (!signOut.ended) reportError(signOut.error, "gmsdash-logout");
  }

  const response = NextResponse.redirect(getSignedOutUrl(), 303);
  clearSessionCookieOnResponse(config, response);
  return response;
}
