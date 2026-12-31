import {
  clearSessionCookieOnResponse,
  logoutSession,
  readSessionCookie,
  refuseSignOutOfOther,
} from "@barrelsgd/auth/server";
import { NextResponse } from "next/server";
import { getAuthConfig, getSignedOutUrl } from "@/lib/auth-config";
import {
  DRAFT_COOKIES,
  DRAFT_COOKIES_SECURE,
  DRAFT_PATH_COOKIE,
} from "@/lib/draft";
import { HANDOVER_LIST_PATH } from "@/lib/notice";
import { isSameOrigin } from "@/lib/request-guards";

const CLEARED = { maxAge: 0, secure: DRAFT_COOKIES_SECURE };

/** Ends the sign-in of this browser, every staff app included; other devices stay signed in. */
export async function POST(request: Request): Promise<NextResponse> {
  // A page on another *.barrels.gd host must not be able to sign a user out.
  if (!isSameOrigin(request.headers)) {
    return new NextResponse("This request did not come from Ops.", {
      status: 403,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  const config = getAuthConfig();
  const refused = await refuseSignOutOfOther(config, request);
  if (refused) return refused;
  const sessionToken = await readSessionCookie(config);

  if (sessionToken) {
    try {
      await logoutSession(config, sessionToken);
    } catch {
      // Clearing the local cookie still signs the browser out when the session
      // has already expired or been revoked upstream.
    }
  }

  const response = NextResponse.redirect(getSignedOutUrl(), 303);
  clearSessionCookieOnResponse(config, response);
  try {
    clearDraft(request, response);
  } catch {
    // The cookie is the visitor's to set. Nothing in it may stop a sign-out,
    // and the draft is only ever shown to the person who typed it.
  }
  return response;
}

/** A refused form's text must not wait for the next person at a shared desk. */
function clearDraft(request: Request, response: NextResponse) {
  const header = request.headers.get("cookie") ?? "";
  const found = header
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${DRAFT_PATH_COOKIE}=`));
  if (!found) return;
  const path = decodeURIComponent(found.slice(DRAFT_PATH_COOKIE.length + 1));
  if (!HANDOVER_LIST_PATH.test(path)) return;
  for (const name of DRAFT_COOKIES) {
    response.cookies.set(name, "", { ...CLEARED, path });
  }
  response.cookies.set(DRAFT_PATH_COOKIE, "", { ...CLEARED, path: "/" });
}
