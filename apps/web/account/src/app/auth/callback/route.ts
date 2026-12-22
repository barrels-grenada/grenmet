import { completeAppSignIn, getRequestOrigin } from "@barrelsgd/auth/server";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { env } from "@/env";
import { getAuthConfig } from "@/lib/auth-config";
import { markSignInCompleted } from "@/lib/sign-in-completed";

/** Single sign-on (ADR-0017): redeem auth's one-use code for an account session. */
export async function GET(request: NextRequest) {
  if (!env.ACCOUNT_SSO_CLIENT_SECRET) {
    return new NextResponse("Single sign-on is not configured", {
      status: 503,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  const response = await completeAppSignIn(getAuthConfig(), request, {
    clientSecret: env.ACCOUNT_SSO_CLIENT_SECRET,
    failurePath: "/signin",
  });
  return markSignInCompleted(response, getRequestOrigin(request.headers));
}
