import {
  contentSecurityPolicyNonceHeaders,
  generateNonce,
  noTransformCacheControl,
} from "@barrelsgd/ui/lib/content-security-policy";
import {
  fullPageOnlyResponse,
  isClientFetch,
} from "@barrelsgd/ui/lib/full-page-only";
import { bodyTooLargeResponse } from "@barrelsgd/ui/lib/request-body-limit";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { env } from "@/env";
import { bodyLimitFor } from "@/lib/body-limit";

/**
 * Every page is for a signed-in staff member, so the HR app is closed by
 * default. These paths answer without a session: sign-in, the single sign-on
 * hand-off (ADR-0017) and health.
 */
// `/csp-report`: browsers post CSP violation reports here without a session (#3462).
const PUBLIC_PATHS = ["/signin", "/api/health", "/csp-report"] as const;
const PUBLIC_PREFIXES = ["/auth/"] as const;

/**
 * Route handlers that set their own caching or redirect: the proxy keeps out
 * of their Cache-Control. Listed explicitly, never guessed from the path shape.
 */
const HANDLER_PATHS: ReadonlySet<string> = new Set([
  "/csp-report",
  "/api/health",
]);

/** A page among the route handlers under `/auth/`. */
const NOT_DONE_PATH = "/auth/not-done";

function isHandlerPath(pathname: string): boolean {
  if (pathname === NOT_DONE_PATH) return false;
  return (
    HANDLER_PATHS.has(pathname) ||
    PUBLIC_PREFIXES.some((p) => pathname.startsWith(p))
  );
}

export function isPublicPath(pathname: string): boolean {
  if (PUBLIC_PATHS.some((path) => pathname === path)) return true;
  return PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/**
 * Routing only: a missing session cookie sends the visitor to sign-in with the
 * path kept. Who may see which organisation is decided by FastAPI on every call.
 *
 * The app's CSP is set here per request (#2348, NONCE_APPS), so every answer,
 * including the sign-in redirect, carries the same nonce.
 */
export function proxy(request: NextRequest) {
  const csp = contentSecurityPolicyNonceHeaders({
    app: "hr",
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
  const response = route(request, requestHeaders);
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
}

function route(request: NextRequest, requestHeaders: Headers): NextResponse {
  const { pathname, search } = request.nextUrl;
  // A router fetch of an address that ends at the sign-in host (another origin)
  // gets a plain answer, so Next loads it as a full page: connect-src would
  // block the redirect (#2348).
  if (
    isClientFetch(request) &&
    (pathname === "/signin" || pathname === "/auth/start")
  ) {
    const plain = fullPageOnlyResponse();
    return new NextResponse(plain.body, plain);
  }
  // Next.js has one body limit for every form (next.config.ts), so the smaller
  // one is held here. The Worker also counts a body that states no length.
  if (Number(request.headers.get("content-length")) > bodyLimitFor(pathname)) {
    const refused = bodyTooLargeResponse();
    return new NextResponse(refused.body, refused);
  }
  if (isPublicPath(pathname)) {
    return NextResponse.next({ request: { headers: requestHeaders } });
  }
  if (!request.cookies.get(env.HR_SESSION_COOKIE_NAME)?.value) {
    const signInUrl = new URL("/signin", request.url);
    signInUrl.searchParams.set("returnTo", `${pathname}${search}`);
    // A plain form post becomes a visit of the sign-in page. Next's own actions keep
    // the answer that its client code knows.
    const isPost =
      request.method === "POST" && !request.headers.has("next-action");
    return NextResponse.redirect(signInUrl, isPost ? 303 : 307);
  }
  return NextResponse.next({ request: { headers: requestHeaders } });
}

/** Skip static assets so JS/CSS chunks are not redirected to /signin. */
export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico|runtime-env\\.js).*)"],
};
