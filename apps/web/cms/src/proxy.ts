import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getEnv } from "./env";

/**
 * Routing only, and before any page renders: a signed-out visit to the editor
 * goes on to the Barrels sign-in and comes back to the same page. The
 * page itself still checks the account (`payload.auth`), so a stale cookie
 * cannot open the editor.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const cookieName = getEnv().CMS_SESSION_COOKIE_NAME;
  if (!request.cookies.get(cookieName)?.value) {
    const start = new URL("/auth/start", request.url);
    start.searchParams.set("returnTo", `${pathname}${search}`);
    return NextResponse.redirect(start);
  }
  // Payload's server-rendered editor receives headers without a request URL.
  const headers = new Headers(request.headers);
  headers.set(
    "x-cms-page",
    request.method === "GET" ? `${pathname}${search}` : ""
  );
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ["/admin", "/admin/:path*"],
};
