import {
  browserSignOutResponse,
  isSameOrigin,
  refuseSignOutOfOther,
} from "@barrelsgd/auth/server";
import { NextResponse } from "next/server";
import { getAuthConfig, getSignedOutUrl } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";
import {
  clearSessionCookieOnResponse,
  readSessionCookie,
  releaseSession,
} from "@/lib/server-session";

/**
 * Signs out of this device, every Barrels app included; other devices stay signed in.
 * With `session=ended` nobody pressed the button: the page found that its session no
 * longer works (`signOut` in `@barrelsgd/auth`), so only that sign-in is let go.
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
  const letGo = new URL(request.url).searchParams.get("session") === "ended";
  if (!letGo) {
    return browserSignOutResponse(config, {
      reportError,
      signedOutUrl: getSignedOutUrl(),
      json: !request.headers.get("accept")?.includes("text/html"),
    });
  }
  const token = await readSessionCookie();
  if (token) {
    await releaseSession(token).catch((error: unknown) =>
      reportError(error, "gaa-admin-release")
    );
  }
  const response = NextResponse.json({ ok: true });
  clearSessionCookieOnResponse(response);
  return response;
}
