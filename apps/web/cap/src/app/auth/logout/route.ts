import {
  browserSignOutResponse,
  refuseSignOutOfOther,
} from "@barrelsgd/auth/server";
import { NextResponse } from "next/server";
import { getAuthConfig, getSignedOutUrl } from "@/lib/desk/auth-config";
import { NOT_DONE_COOKIE, NOT_DONE_OPTIONS } from "@/lib/desk/not-done";
import { isSameOrigin } from "@/lib/desk/request-guards";
import { reportError } from "@/lib/report-error";

/** Ends the sign-in of this browser, every staff app included; other devices stay signed in. */
export async function POST(request: Request): Promise<NextResponse> {
  // A page on another *.barrels.gd host must not be able to sign a forecaster out.
  if (!isSameOrigin(request.headers)) {
    return new NextResponse(
      "This request did not come from the warning desk.",
      {
        status: 403,
        headers: { "Cache-Control": "private, no-store" },
      }
    );
  }
  const config = getAuthConfig();
  const refused = await refuseSignOutOfOther(config, request);
  if (refused) return refused;
  const response = await browserSignOutResponse(config, {
    reportError,
    signedOutUrl: getSignedOutUrl(),
  });
  response.headers.set("Cache-Control", "private, no-store");
  // The next person at this browser did not ask for what was refused.
  response.cookies.set(NOT_DONE_COOKIE, "", { ...NOT_DONE_OPTIONS, maxAge: 0 });
  return response;
}
