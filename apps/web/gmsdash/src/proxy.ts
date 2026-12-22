import { sessionTokenFrom, startAppSignIn } from "@barrelsgd/auth/server";
import {
  contentSecurityPolicyNonceHeaders,
  generateNonce,
  noTransformCacheControl,
} from "@barrelsgd/ui/lib/content-security-policy";
import {
  fullPageOnlyResponse,
  isClientFetch,
} from "@barrelsgd/ui/lib/full-page-only";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getAuthConfig } from "@/lib/auth-config";
import { env } from "@/lib/env";

const PUBLIC_PATHS = [
  "/signin",
  "/api/health",
  "/auth/start",
  "/auth/callback",
  // Browsers post CSP violation reports here without a session (#3462).
  "/csp-report",
];

/**
 * Route handlers that set their own caching or redirect: the proxy keeps out
 * of their Cache-Control. The `/auth/` and `/api/` routes and the report
 * intake are listed explicitly, never guessed from the path shape.
 */
const HANDLER_PATHS: ReadonlySet<string> = new Set([
  "/csp-report",
  "/api/health",
]);
const HANDLER_PREFIXES = ["/auth/", "/api/"] as const;

function isHandlerPath(pathname: string): boolean {
  return (
    HANDLER_PATHS.has(pathname) ||
    HANDLER_PREFIXES.some((prefix) => pathname.startsWith(prefix))
  );
}

function isPublicPath(pathname: string): boolean {
  // The home page explains the service to visitors who have not signed in.
  if (pathname === "/") return true;
  return PUBLIC_PATHS.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`)
  );
}

/**
 * Routing only: a missing session cookie goes to sign-in. Who may see which
 * organisation's data is decided by FastAPI on every call (app-scoped token plus
 * the organisation's `gmsdash` entitlement).
 *
 * This proxy also sets the app's CSP for each request (#2348, NONCE_APPS), so
 * every answer, including the redirects, carries the same nonce.
 */
export function proxy(request: NextRequest) {
  const csp = contentSecurityPolicyNonceHeaders({
    app: "gmsdash",
    dsn: env.NEXT_PUBLIC_SENTRY_DSN,
    environment: env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
    isProduction: env.NODE_ENV === "production",
    nonce: generateNonce(),
  });
  const requestHeaders = new Headers(request.headers);
  // A client-sent CSP request header must never reach Next or pick the nonce.
  requestHeaders.delete("content-security-policy");
  requestHeaders.delete("content-security-policy-report-only");
  // Next reads the nonce from the request's CSP header (enforcing, or
  // Report-Only while the app is not enforced) and puts it on its own scripts.
  const forwarded = csp[0];
  if (forwarded) {
    requestHeaders.set(forwarded.key, forwarded.value);
  }
  const withCsp = <T extends Response>(response: T): T => {
    for (const { key, value } of csp) {
      response.headers.set(key, value);
    }
    // Route handlers keep the Cache-Control they set (see isHandlerPath).
    if (csp.length > 0 && !isHandlerPath(request.nextUrl.pathname)) {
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
  withCsp: <T extends Response>(response: T) => T
) {
  const { pathname, search } = request.nextUrl;
  // Signed-out visitors: one hop to auth, the same response /auth/start gives.
  // A failed hand-off (sign_in=expired) stays on the page, which shows "Sign-in
  // did not finish" instead of redirecting again (that would loop).
  // A client fetch (Next prefetch or soft navigation) of an address that ends
  // at the auth host gets a plain 200, so Next loads it as a full page and
  // connect-src never sees the cross-origin redirect (#2611, #2348).
  if (
    isClientFetch(request) &&
    (pathname === "/signin" || pathname === "/auth/start")
  ) {
    return withCsp(fullPageOnlyResponse());
  }
  if (pathname === "/signin") {
    if (request.nextUrl.searchParams.get("sign_in") === "expired") {
      return next();
    }
    return withCsp(startAppSignIn(getAuthConfig(), request));
  }
  if (
    isPublicPath(pathname) ||
    pathname === "/auth/logout" ||
    pathname === "/auth/logout-all"
  ) {
    return next();
  }
  if (!sessionTokenFrom(request.cookies, env.GMSDASH_SESSION_COOKIE_NAME)) {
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
