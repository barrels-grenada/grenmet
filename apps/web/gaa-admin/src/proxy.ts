import {
  addressHeaders,
  isCloudflareWorker,
  startAppSignIn,
} from "@barrelsgd/auth/server";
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
import {
  getAuthApiBaseUrl,
  getAuthApiPrefix,
  getAuthConfig,
  getSessionCookieName,
} from "@/lib/auth-config";
import { capDeskDestination, isCapPortalPath } from "@/lib/cap-desk-paths";
import { env, getCapDeskUrl } from "@/lib/env";
import { PAGE_ACCOUNT_HEADER } from "@/lib/page-account";
import { isWriteMethod, PAGE_OUT_OF_DATE } from "@/lib/request-guards";

/** Request header the proxy sets so server layouts know where to return to. */
export const RETURN_TO_HEADER = "x-return-to";

const PUBLIC_PATHS = [
  "/signin",
  "/api",
  "/auth/start",
  "/auth/lock",
  "/auth/callback",
  "/auth/logout",
  "/auth/logout-all",
  // Browsers post CSP violation reports here without a session (#3462).
  "/csp-report",
];

/**
 * Route handlers that set their own caching or redirect: the proxy keeps out
 * of their Cache-Control. Listed explicitly, never guessed from the path shape.
 */
const HANDLER_PATHS: ReadonlySet<string> = new Set(["/csp-report"]);

function isHandlerPath(pathname: string): boolean {
  return (
    HANDLER_PATHS.has(pathname) ||
    pathname === "/api" ||
    pathname.startsWith("/api/") ||
    pathname.startsWith("/auth/")
  );
}

function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`)
  );
}

/**
 * Routing, and the app's CSP for each request (#2348, NONCE_APPS). Every answer
 * carries the same nonce, including redirects and rewrites, and no-transform
 * stops Cloudflare's HTML rewrites (their scripts carry no nonce).
 */
export function proxy(request: NextRequest) {
  const csp = contentSecurityPolicyNonceHeaders({
    app: "gaa-admin",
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
  // A rewrite answers the API proxy's data (JSON, archive files), not a page:
  // it keeps its own headers and carries no policy.
  if (response.headers.has("x-middleware-rewrite")) {
    return response;
  }
  for (const { key, value } of csp) {
    response.headers.set(key, value);
  }
  // Route handlers keep the Cache-Control they set (see isHandlerPath).
  if (csp.length > 0 && !isHandlerPath(request.nextUrl.pathname)) {
    response.headers.set(
      "Cache-Control",
      noTransformCacheControl(response.headers.get("Cache-Control"))
    );
  }
  return response;
}

/**
 * A client fetch of an address that ends in a redirect to another origin
 * (auth.barrels.gd, or the CAP desk for the retired /cap pages) gets a plain, non-RSC
 * answer. Next's router then loads the address as a full page, so the
 * cross-origin hop is a navigation and connect-src never sees it. Same fix as
 * bookings (#2611); GRENMET-PRODUCTION-1S, #2348.
 */
function fullPageOnly(request: NextRequest, path: string): Response | null {
  const crossOrigin =
    (path === "/signin" &&
      request.nextUrl.searchParams.get("sign_in") !== "expired") ||
    path === "/auth/start" ||
    capDeskDestination(path, getCapDeskUrl()) !== null;
  return crossOrigin && isClientFetch(request) ? fullPageOnlyResponse() : null;
}

/**
 * A rewrite to the API relays the incoming request headers. Behind our own proxy
 * they are passed on as they are. On Cloudflare Workers the address headers are
 * replaced by the ones `authApiFetch` sends (#4265).
 */
function rewriteToApi(request: NextRequest, target: URL): NextResponse {
  if (!isCloudflareWorker()) {
    return NextResponse.rewrite(target);
  }
  const headers = new Headers(request.headers);
  headers.delete("x-forwarded-for");
  headers.delete("x-real-ip");
  for (const [name, value] of Object.entries(addressHeaders(request.headers))) {
    headers.set(name, value);
  }
  return NextResponse.rewrite(target, { request: { headers } });
}

function route(request: NextRequest, requestHeaders: Headers): Response {
  const { pathname, search } = request.nextUrl;
  const path = pathname === "" ? "/" : pathname;
  const fullPage = fullPageOnly(request, path);
  if (fullPage) {
    return fullPage;
  }
  const desk = capDeskDestination(path, getCapDeskUrl());
  if (desk) {
    desk.search = search;
    return NextResponse.redirect(desk, 307);
  }
  // No usable desk address (unset in production): the pages are gone, so say so
  // rather than redirect to localhost or ask for sign-in.
  if (isCapPortalPath(path)) {
    return new NextResponse("Not found", {
      status: 404,
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "text/plain; charset=utf-8",
      },
    });
  }

  // Runtime routing only: FastAPI validates cookies and CSRF. The page compares its
  // account with the session that gives the CSRF token (`namedWriteHeaders`) and names
  // it here. 409, because the forms show the reason of a 409. This avoids
  // baking environment-specific API hosts into the standalone build.
  let upstreamPath: string | null = null;
  if (path === "/_backend/browser-session")
    upstreamPath = "/auth/browser/session";
  else if (path.startsWith("/_backend/weather/")) {
    upstreamPath = `/wxproducts/${path.slice("/_backend/weather/".length)}`;
  }
  if (path.startsWith("/_backend/wxwatch/")) {
    upstreamPath = `/wxwatch/${path.slice("/_backend/wxwatch/".length)}`;
  }
  if (upstreamPath) {
    if (
      isWriteMethod(request.method) &&
      !request.headers.get(PAGE_ACCOUNT_HEADER)
    )
      return NextResponse.json({ detail: PAGE_OUT_OF_DATE }, { status: 409 });
    const target = new URL(
      `${getAuthApiPrefix()}${upstreamPath}`,
      getAuthApiBaseUrl()
    );
    target.search = search;
    return rewriteToApi(request, target);
  }
  const sessionToken = request.cookies.get(getSessionCookieName())?.value;

  // Signed-out visitors: one hop to auth, the same response /auth/start gives.
  // A failed hand-off (sign_in=expired) stays on the page, which shows "Sign-in
  // did not finish" instead of redirecting again (that would loop).
  if (path === "/signin") {
    if (request.nextUrl.searchParams.get("sign_in") === "expired") {
      return NextResponse.next({ request: { headers: requestHeaders } });
    }
    // A session that is locked, not over, is unlocked there instead.
    if (sessionToken) {
      return NextResponse.redirect(
        new URL(`/auth/start${request.nextUrl.search}`, request.url)
      );
    }
    return startAppSignIn(getAuthConfig(), request);
  }

  if (isPublicPath(path)) {
    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  if (!sessionToken) {
    const signInUrl = new URL("/signin", request.url);
    signInUrl.searchParams.set("returnTo", `${path}${search}`);
    return NextResponse.redirect(signInUrl);
  }

  // The layout cannot see the address. When the session turns out to be over
  // (absolute lifetime or idle timeout, #2915) it sends the person to sign in
  // and back to this page, using this header.
  requestHeaders.set(RETURN_TO_HEADER, `${path}${search}`);
  return NextResponse.next({ request: { headers: requestHeaders } });
}

/**
 * Only run proxy on app routes; exclude static assets so JS/CSS chunks are not
 * redirected to /signin.
 *
 * `wxwatch/.*\.` exempts the archive files under `public/wxwatch/` — anything
 * with a dot in it, i.e. a filename. next/image fetches those server-side
 * without the session cookie, so redirecting them to /signin makes every image
 * fail to render. The `/wxwatch` pages carry no dot and stay behind auth.
 *
 * `api/` is exempt (#2351): for a matched path Next copies the whole request
 * body before the proxy runs, so any signed-out POST would hold up to the copy
 * limit in memory, and a large upload would be cut at 10 MB. `/api/[...path]`
 * checks the origin, the session cookie and the token exchange before it reads
 * the body. The lookahead needs the slash, so a bare `/api` and `/apiary` still
 * go through the proxy.
 */
export const config = {
  matcher: [
    "/",
    // maplibre-gl-worker.mjs: the map's web worker (src/lib/maplibre-worker.ts);
    // a redirect to /signin would leave every map blank.
    "/((?!_next/static|_next/image|favicon\\.ico|runtime-env\\.js|maplibre-gl-worker\\.mjs|staff-alerts\\.js$|manifest\\.webmanifest$|images/|api/|wxwatch/.*\\.).*)",
  ],
};
