import { completeAppSignIn } from "@barrelsgd/auth/server";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getAuthConfig } from "@/lib/auth-config";
import { env } from "@/lib/env";

/** Single sign-on (ADR-0017): redeem auth's one-use code for a console session. */
export function GET(request: NextRequest) {
  if (!env.BARRELS_ADMIN_SSO_CLIENT_SECRET) {
    return new NextResponse("Single sign-on is not configured", {
      status: 503,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  return completeAppSignIn(getAuthConfig(), request, {
    clientSecret: env.BARRELS_ADMIN_SSO_CLIENT_SECRET,
    failurePath: "/signin",
  });
}
