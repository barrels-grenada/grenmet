import { signOutOfAllAppsResponse } from "@barrelsgd/auth/server";
import type { NextResponse } from "next/server";
import { getAuthConfig } from "../../../lib/auth-config";

/** Ends every session of the person this page was drawn for (ADR-0017). */
export function POST(request: Request): Promise<NextResponse> {
  const config = getAuthConfig();
  return signOutOfAllAppsResponse(config, request, {
    // Not back to /signin: the live account session would sign this browser
    // straight in again (ADR-0017), so auth explains and offers the choice.
    signedOutUrl: ({ all }) =>
      new URL(all ? "/signed-out?all=1" : "/signed-out", config.authAppUrl),
  });
}
