import { startAppSignIn } from "@barrelsgd/auth/server";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getAuthConfig } from "@/lib/auth-config";
import { env } from "@/lib/env";

const PUBLIC_PATHS = [
  "/signin",
  "/api/health",
  "/auth/start",
  "/auth/callback",
];

function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`)
  );
}

/**
 * Routing only, and every page needs an account (no guest view): a missing
 * session cookie goes to sign-in. Who may see which organisation's picture is
 * decided by FastAPI on every call. The polling route answers 401 itself, so a
 * lapsed session shows as a sign-in prompt and never as a redirect page body.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  // Signed-out visitors: one hop to auth, the same response /auth/start gives.
  // A failed hand-off (sign_in=expired) stays on the page, which says so
  // instead of redirecting again (that would loop).
  if (pathname === "/signin") {
    if (request.nextUrl.searchParams.get("sign_in") === "expired") {
      return NextResponse.next();
    }
    return startAppSignIn(getAuthConfig(), request);
  }
  if (isPublicPath(pathname) || pathname === "/auth/logout") {
    return NextResponse.next();
  }
  if (!request.cookies.get(env.OPS_SESSION_COOKIE_NAME)?.value) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "signed-out" }, { status: 401 });
    }
    const signInUrl = new URL("/signin", request.url);
    signInUrl.searchParams.set("returnTo", `${pathname}${search}`);
    return NextResponse.redirect(signInUrl);
  }
  return NextResponse.next();
}

/** Skip static assets so JS/CSS chunks are not redirected to /signin. */
export const config = {
  matcher: [
    "/",
    "/((?!_next/static|_next/image|favicon\\.ico|runtime-env\\.js).*)",
  ],
};
