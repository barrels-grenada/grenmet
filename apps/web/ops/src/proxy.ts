import { startAppSignIn } from "@barrelsgd/auth/server";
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
import { BUDGET_PAGE } from "@/lib/budget/pages";
import { env } from "@/lib/env";
import { FLEET_PAGE } from "@/lib/fleet/pages";
import { SECURITY_PAGE } from "@/lib/guarding/pages";
import { INSPECTION_PAGE } from "@/lib/inspections/pages";
import { MAINTENANCE_PAGE } from "@/lib/maintenance/pages";
import {
  FLASH_COOKIE,
  HANDOVER_LIST_PATH,
  LOG_PAGE_PATH,
  LOG_START_FLASH_COOKIE,
  lostCookie,
} from "@/lib/notice";
import { PASS_PAGE } from "@/lib/passes/pages";
import { PURCHASE_PAGE } from "@/lib/purchase/pages";
import { REPORT_PAGE } from "@/lib/report-pages";
import {
  isSameOrigin,
  RETURN_TO_HEADER,
  signInAfterPost,
  wantsJson,
} from "@/lib/request-guards";
import { REQUEST_PAGE } from "@/lib/requests/pages";
import { TENANCY_PAGE } from "@/lib/tenancies/pages";
import { TICKET_PAGE } from "@/lib/tickets/pages";
import { WORK_PAGE } from "@/lib/work/pages";

/** A page: at the top it would take the address of an organisation with that name. */
const UNLOCK_PAGE = "/auth/unlock";

const PUBLIC_PATHS = [
  "/signin",
  "/api/health",
  "/auth/start",
  "/auth/lock",
  UNLOCK_PAGE,
  "/auth/callback",
  // Browsers post CSP violation reports here without a session (#3462).
  "/csp-report",
];

/** Route handlers set their own Cache-Control; the proxy leaves it alone. */
const HANDLER_PATHS: ReadonlySet<string> = new Set([
  "/csp-report",
  "/api/health",
]);
const HANDLER_PREFIXES = ["/auth/", "/api/"] as const;

function isHandlerPath(pathname: string): boolean {
  if (pathname === UNLOCK_PAGE) return false;
  return (
    HANDLER_PATHS.has(pathname) ||
    HANDLER_PREFIXES.some((prefix) => pathname.startsWith(prefix))
  );
}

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
  const csp = contentSecurityPolicyNonceHeaders({
    app: "ops",
    dsn: env.NEXT_PUBLIC_SENTRY_DSN,
    environment: env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
    isProduction: env.NODE_ENV === "production",
    nonce: generateNonce(),
  });
  const requestHeaders = new Headers(request.headers);
  // A client-sent CSP request header must never reach Next or pick the nonce.
  requestHeaders.delete("content-security-policy");
  requestHeaders.delete("content-security-policy-report-only");
  // Overwrites what a client sent under this name.
  const { pathname, search } = request.nextUrl;
  requestHeaders.set(RETURN_TO_HEADER, `${pathname}${search}`);
  const forwarded = csp[0];
  if (forwarded) {
    requestHeaders.set(forwarded.key, forwarded.value);
  }
  const withCsp = (response: NextResponse): NextResponse => {
    for (const { key, value } of csp) {
      response.headers.set(key, value);
    }
    if (csp.length > 0 && !isHandlerPath(request.nextUrl.pathname)) {
      // Stop Cloudflare's HTML rewrites, whose scripts carry no nonce.
      response.headers.set(
        "Cache-Control",
        noTransformCacheControl(response.headers.get("Cache-Control"))
      );
    }
    return response;
  };
  const next = () => {
    const response = NextResponse.next({
      request: { headers: requestHeaders },
    });
    spendFlash(request, response);
    return withCsp(response);
  };
  return route(request, next, withCsp);
}

const FORM_PAGE =
  /^\/[A-Za-z0-9-]{1,100}(?:\/(?:incidents|log\/entries|log\/handovers|safety\/[a-z-]{1,40})\/[A-Za-z0-9_-]{1,100}|\/log\/(?:airports|following)|\/safety(?:\/new)?)?$/u;

/**
 * A notice shows once: this request still carries the flash cookie, the next
 * one will not. A raw header, because `response.cookies.set` would also hide
 * the cookie from the page being rendered now.
 */
function spendFlash(request: NextRequest, response: NextResponse) {
  const { pathname } = request.nextUrl;
  const log = LOG_PAGE_PATH.test(pathname);
  const pages = [
    HANDOVER_LIST_PATH,
    FORM_PAGE,
    REPORT_PAGE,
    INSPECTION_PAGE,
    FLEET_PAGE,
    PASS_PAGE,
    SECURITY_PAGE,
    TENANCY_PAGE,
    BUDGET_PAGE,
    WORK_PAGE,
    MAINTENANCE_PAGE,
    PURCHASE_PAGE,
    REQUEST_PAGE,
    TICKET_PAGE,
  ];
  if (!(log || pages.some((page) => page.test(pathname)))) return;
  // A `__Host-` cookie can be cleared only with `Path=/` and `Secure`.
  const secure = env.NODE_ENV === "production" ? "; Secure" : "";
  for (const [name, path, flag] of [
    [log ? LOG_START_FLASH_COOKIE : FLASH_COOKIE, pathname, ""],
    [lostCookie(pathname), "/", secure],
  ] as const) {
    const cookie = request.cookies.get(name);
    if (!cookie) continue;
    response.headers.append(
      "set-cookie",
      `${name}=; Path=${path}; Max-Age=0; HttpOnly; SameSite=Lax${flag}`
    );
  }
}

function signedOutApi(request: NextRequest) {
  if (request.method !== "POST" || wantsJson(request)) {
    return NextResponse.json({ error: "signed-out" }, { status: 401 });
  }
  if (!isSameOrigin(request.headers)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  return signInAfterPost(request);
}

function route(
  request: NextRequest,
  next: () => NextResponse,
  withCsp: (response: NextResponse) => NextResponse
) {
  const { pathname, search } = request.nextUrl;
  // A router fetch of an address that ends at the sign-in host (another origin)
  // gets a plain answer, so Next loads it as a full page: connect-src would
  // block the redirect (#2348).
  if (
    isClientFetch(request) &&
    (pathname === "/signin" || pathname === "/auth/start")
  ) {
    const plain = fullPageOnlyResponse();
    return withCsp(new NextResponse(plain.body, plain));
  }
  // Signed-out visitors: one hop to auth, the same response /auth/start gives.
  // A failed hand-off (sign_in=expired) stays on the page, which says so
  // instead of redirecting again (that would loop).
  if (pathname === "/signin") {
    if (request.nextUrl.searchParams.get("sign_in") === "expired") {
      return next();
    }
    // A session that is locked, not over, is unlocked there instead.
    if (request.cookies.has(env.OPS_SESSION_COOKIE_NAME)) {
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
  if (!request.cookies.get(env.OPS_SESSION_COOKIE_NAME)?.value) {
    // The calls of the service pages: that route itself says "signed out", also to a
    // POST without a body, which looks like a form here.
    if (pathname.startsWith("/api/v1/")) return next();
    if (pathname.startsWith("/api/")) {
      return withCsp(signedOutApi(request));
    }
    const signInUrl = new URL("/signin", request.url);
    signInUrl.searchParams.set("returnTo", `${pathname}${search}`);
    return withCsp(NextResponse.redirect(signInUrl));
  }
  return next();
}

/**
 * Skip static assets so JS/CSS chunks are not redirected to /signin. Photos
 * and the large forms have their own caps and check origin and session.
 */
export const config = {
  matcher: [
    "/",
    "/((?!_next/static|_next/image|favicon\\.ico|runtime-env\\.js|maplibre-gl-worker\\.mjs|api/photos/|api/org/[A-Za-z0-9-]{1,100}/(?:tenancies/[A-Za-z0-9_-]{1,100}/check-save|inspections/[A-Za-z0-9_-]{1,100}/finish|security/register/report|vehicles/[A-Za-z0-9_-]{1,100}/check|tenancies/register/list|passes/conditions)$).*)",
  ],
};
