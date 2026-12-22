import { sessionTokenFrom } from "@barrelsgd/auth/server";
import {
  contentSecurityPolicyNonceHeaders,
  generateNonce,
  noTransformCacheControl,
} from "@barrelsgd/ui/lib/content-security-policy";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { env } from "@/env";
import {
  ONBOARDING_COOKIE,
  ONBOARDING_PATH,
  onboardingCookieOptions,
} from "@/lib/onboarding";

/**
 * Every page is for a signed-in person, so the account app is closed by
 * default. These paths answer without a session: sign-in and the single
 * sign-on hand-off (ADR-0017), health, the same-origin API proxy, which
 * checks its own session and answers 401 JSON rather than a redirect, and the
 * page shown after an account is deleted (no session is left by then).
 */
const PUBLIC_PREFIXES = [
  "/signin",
  "/account-deleted",
  "/auth/",
  "/api/",
  "/csp-report",
] as const;

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PREFIXES.some((prefix) =>
    prefix.endsWith("/")
      ? pathname.startsWith(prefix)
      : pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

/**
 * Routing only: a missing session cookie sends the visitor to sign-in with
 * the path kept. Who may see which data is decided by FastAPI on every call.
 *
 * It also sets the Content-Security-Policy per request with a fresh nonce
 * (#2348, `NONCE_APPS`): `script-src` has `'nonce-<n>' 'strict-dynamic'` and
 * no `'unsafe-inline'`.
 */
export function proxy(request: NextRequest) {
  const csp = contentSecurityPolicyNonceHeaders({
    app: "account",
    dsn: env.NEXT_PUBLIC_SENTRY_DSN,
    environment: env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
    isProduction: env.NODE_ENV === "production",
    nonce: generateNonce(),
  });
  const requestHeaders = new Headers(request.headers);
  // A client-sent CSP request header must never reach Next or pick the nonce
  // (on the Report-Only rollback path ours would not replace it).
  requestHeaders.delete("content-security-policy");
  requestHeaders.delete("content-security-policy-report-only");
  // Next reads the nonce from the request's CSP header (enforcing, or
  // Report-Only when the app is not enforced) and puts it on its own scripts;
  // the root layout reads it for the theme script.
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

/**
 * Addresses that end in a redirect to the auth app (another origin). The
 * content security policy's connect-src does not name that origin, so a client
 * fetch (the `RSC` header, `_rsc` parameter) of one gets a plain answer and
 * Next loads the address as a full page itself (#2348).
 */
const FULL_PAGE_ONLY_PATHS: readonly string[] = ["/signin", "/auth/start"];

function route(
  request: NextRequest,
  next: () => NextResponse,
  withCsp: (response: NextResponse) => NextResponse
) {
  const { pathname, search } = request.nextUrl;
  if (
    (request.headers.has("rsc") || request.nextUrl.searchParams.has("_rsc")) &&
    FULL_PAGE_ONLY_PATHS.includes(pathname)
  ) {
    return withCsp(
      new NextResponse("Load this address as a full page.", {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
          "Content-Type": "text/plain; charset=utf-8",
        },
      })
    );
  }
  if (isPublicPath(pathname)) return next();
  if (!sessionTokenFrom(request.cookies, env.ACCOUNT_SESSION_COOKIE_NAME)) {
    const signInUrl = new URL("/signin", request.url);
    signInUrl.searchParams.set("returnTo", `${pathname}${search}`);
    return withCsp(NextResponse.redirect(signInUrl));
  }
  const response = next();
  // Opening the onboarding flow counts as seeing it (#3427): home sends a new
  // account there only until its first visit, even when every step is skipped
  // with a plain link. A page render cannot set cookies, so it is done here.
  if (pathname === ONBOARDING_PATH && !request.cookies.get(ONBOARDING_COOKIE)) {
    response.cookies.set(
      ONBOARDING_COOKIE,
      "1",
      onboardingCookieOptions(env.NODE_ENV === "production")
    );
  }
  return response;
}

/** Skip static assets so JS/CSS chunks are not redirected to sign-in. */
export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico|runtime-env\\.js).*)"],
};
