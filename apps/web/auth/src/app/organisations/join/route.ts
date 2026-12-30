import type { NextRequest, NextResponse } from "next/server";
import { legacyAccountRedirect } from "@/lib/legacy-account-redirect";

/**
 * "Ask to join" of every app that refuses an account. The apps know the sign-in
 * site's address only, so the page is reached through here; the query string, with
 * the app's key, is carried over to the account app.
 */
export function GET(request: NextRequest): NextResponse {
  return legacyAccountRedirect("/organisations/join", request.url);
}
