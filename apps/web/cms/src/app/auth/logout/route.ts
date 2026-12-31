import {
  browserSignOutResponse,
  refuseSignOutOfOther,
} from "@barrelsgd/auth/server";
import { getAuthConfig } from "../../../lib/auth-config";
import { reportError } from "../../../lib/report-error";
import { isSameOrigin } from "../../../lib/request-guards";

/** Signs out of this device, every Barrels app included; other devices stay signed in. */
export async function POST(request: Request) {
  // A page on another *.barrels.gd host must not be able to sign a user out,
  // and a POST with no Origin is refused too.
  if (!isSameOrigin(request.headers))
    return new Response("Forbidden", { status: 403 });
  const config = getAuthConfig();
  const refused = await refuseSignOutOfOther(config, request);
  if (refused) return refused;
  return browserSignOutResponse(config, {
    reportError,
    signedOutUrl: new URL("/signed-out", config.authAppUrl),
  });
}
