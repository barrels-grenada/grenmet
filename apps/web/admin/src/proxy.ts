import { startAppSignIn } from "@barrelsgd/auth/server";
import {
  contentSecurityPolicyNonceHeaders,
  generateNonce,
  noTransformCacheControl,
} from "@barrelsgd/ui/lib/content-security-policy";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getAuthConfig } from "@/lib/auth-config";
import { env } from "@/lib/env";

const PUBLIC_PATHS = [
  "/signin",
  "/api/health",
  "/csp-report",
  "/auth/start",
  "/auth/lock",
  "/auth/callback",
];

function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`)
  );
}

/**
 * Routing only: a missing session cookie goes to sign-in. Whether the account
 * is allowed in (an active Barrels superuser) is decided on the server per
 * request in `lib/staff-gate.ts`, and FastAPI checks it again on every call.
 */
export function proxy(request: NextRequest) {
  const nonce = generateNonce();
  const csp = contentSecurityPolicyNonceHeaders({
    app: "admin",
    dsn: env.NEXT_PUBLIC_SENTRY_DSN,
    environment: env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
    isProduction: env.NODE_ENV === "production",
    nonce,
  });
  const requestHeaders = new Headers(request.headers);
  // A client-sent CSP request header must never reach Next or pick the nonce
  // (on the Report-Only rollback path ours would not replace it).
  requestHeaders.delete("content-security-policy");
  requestHeaders.delete("content-security-policy-report-only");
  // Next reads the nonce from the request's CSP header (enforcing, or
  // Report-Only when the app is not enforced).
  const forwarded = csp[0];
  if (forwarded) {
    requestHeaders.set(forwarded.key, forwarded.value);
  }
  const withCsp = (response: NextResponse): NextResponse => {
    for (const { key, value } of csp) {
      response.headers.set(key, value);
    }
    if (csp.length > 0) {
      // Stop Cloudflare's HTML rewrites, whose scripts carry no nonce.
      response.headers.set(
        "Cache-Control",
        noTransformCacheControl(response.headers.get("Cache-Control"))
      );
    }
    return response;
  };
  const next = () =>
    withCsp(NextResponse.next({ request: { headers: requestHeaders } }));
  return route(request, next, withCsp);
}

function route(
  request: NextRequest,
  next: () => NextResponse,
  withCsp: (response: NextResponse) => NextResponse
) {
  const { pathname, search } = request.nextUrl;
  // Signed-out visitors: go straight to auth in one hop. This is what
  // /auth/start does, minus a redirect. A failed hand-off (sign_in=expired)
  // still lands on the sign-in page so the message can show.
  if (
    pathname === "/signin" &&
    request.nextUrl.searchParams.get("sign_in") !== "expired"
  ) {
    // A session that is locked, not over, is unlocked there instead.
    if (request.cookies.has(env.BARRELS_ADMIN_SESSION_COOKIE_NAME)) {
      return withCsp(
        NextResponse.redirect(
          new URL(`/auth/start${request.nextUrl.search}`, request.url)
        )
      );
    }
    return withCsp(startAppSignIn(getAuthConfig(), request));
  }
  if (isPublicPath(pathname) || pathname === "/auth/logout") {
    return next();
  }
  if (!request.cookies.get(env.BARRELS_ADMIN_SESSION_COOKIE_NAME)?.value) {
    const signInUrl = new URL("/signin", request.url);
    signInUrl.searchParams.set("returnTo", `${pathname}${search}`);
    return withCsp(NextResponse.redirect(signInUrl));
  }
  return next();
}

/** Skip static assets so JS/CSS chunks are not redirected to /signin. */
export const config = {
  matcher: [
    "/",
    "/((?!_next/static|_next/image|favicon\\.ico|runtime-env\\.js).*)",
  ],
};
