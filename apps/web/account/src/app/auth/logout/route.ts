import {
  browserSignOutResponse,
  refuseSignOutOfOther,
} from "@barrelsgd/auth/server";
import { NextResponse } from "next/server";
import { getAuthConfig, getSignedOutUrl } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";
import { isSameOrigin } from "@/lib/request-guards";

/** Signs out of this device, every Barrels app included; other devices stay signed in. */
export async function POST(request: Request): Promise<Response> {
  // A page on another *.barrels.gd host must not be able to sign a user out.
  if (!isSameOrigin(request.headers)) {
    return new NextResponse("Forbidden", { status: 403 });
  }
  const config = getAuthConfig();
  const refused = await refuseSignOutOfOther(config, request);
  if (refused) return refused;
  return browserSignOutResponse(config, {
    reportError,
    signedOutUrl: getSignedOutUrl(),
  });
}
