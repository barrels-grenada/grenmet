import { signOutOfAllAppsResponse } from "@barrelsgd/auth/server";
import type { NextResponse } from "next/server";
import { getAuthConfig, getSignedOutUrl } from "@/lib/auth-config";

/** Ends every session of the person this page was drawn for (ADR-0017). */
export function POST(request: Request): Promise<NextResponse> {
  return signOutOfAllAppsResponse(getAuthConfig(), request, {
    signedOutUrl: getSignedOutUrl,
  });
}
