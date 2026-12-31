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
  authConfig,
  getSignedOutUrl,
  getSignOutFailedUrl,
} from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

/**
 * Signs out of this device, every Barrels app included; other devices stay signed in.
 * A form post is sent on to a page; the community button calls this with fetch and
 * gets JSON.
 */
export async function POST(request: Request) {
  // A page on another *.barrels.gd host must not be able to sign a user out.
  if (!isSameOrigin(request.headers)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const refused = await refuseSignOutOfOther(authConfig, request);
  if (refused) return refused;

  const isPage = request.headers.get("accept")?.includes("text/html") ?? false;
  let landing: string | URL = new URL("/", getRequestOrigin(request.headers));
  const sessionToken = await readSessionCookie(authConfig);
  if (sessionToken) {
    const signOut = await signOutOfBrowser(authConfig, sessionToken);
    if (!signOut.ended) {
      reportError(signOut.error, "events-logout");
      // The cookie stays, so that the button can try again.
      if (!isPage) {
        return NextResponse.json({ error: "Not signed out" }, { status: 502 });
      }
      landing = getSignOutFailedUrl();
    }
  } else {
    // Nothing was ended: Barrels itself can still be signed in, and auth's page says so.
    landing = getSignedOutUrl();
    if (!isPage) return NextResponse.json({ check: landing, ok: true });
  }
  const response = isPage
    ? NextResponse.redirect(landing, 303)
    : NextResponse.json({ ok: true });
  clearSessionCookieOnResponse(authConfig, response);
  return response;
}
