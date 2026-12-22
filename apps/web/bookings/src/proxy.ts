import { sessionTokenFrom } from "@barrelsgd/auth/server";
import {
  contentSecurityPolicyNonceHeaders,
  generateNonce,
  noTransformCacheControl,
} from "@barrelsgd/ui/lib/content-security-policy";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { env } from "@/env";
import { bookingLinkExists } from "@/lib/booking-link-exists";
import { isBusinessSlug, isReservedSlug } from "@/lib/slug";
import { storefrontExists } from "@/lib/storefront-exists";

/** Staff area: business owners and staff sign in with a Barrels account. */
const PROTECTED_PREFIX = "/studio";

function isProtectedPath(pathname: string): boolean {
  return (
    pathname === PROTECTED_PREFIX || pathname.startsWith(`${PROTECTED_PREFIX}/`)
  );
}

/** The header for any response to a request that carries the session cookie. */
export const PRIVATE_NO_STORE = "private, no-store";

/** Route handlers at fixed addresses that set their own Cache-Control. */
const HANDLER_PATHS: ReadonlySet<string> = new Set([
  "/studio-manifest.webmanifest",
  "/robots.txt",
  "/sitemap.xml",
  "/llms.txt",
  "/csp-report",
]);

/**
 * Whether a request is for a route handler that sets its own caching: the
 * `/files/<id>` logos (`public, max-age=60`), the studio manifest
 * (`public, max-age=3600`), robots, sitemap, llms.txt, the report intake,
 * `/api/*`, the `/studio-icons/<name>.png` static files and the
 * `/<business-slug>/booking/<token>/ics` file. Headers a proxy sets on
 * the response override the handler's, so these are left alone (#3462).
 * Everything else is a document. This is an explicit list, never a guess from
 * the shape of the path: a signed token has dots (`v1.<hex>.<expires>.<tag>`)
 * and a business may be called `ics`.
 */
export function isHandlerPath(pathname: string): boolean {
  if (HANDLER_PATHS.has(pathname)) {
    return true;
  }
  const segments = pathname.split("/").filter(Boolean);
  const [first, second, third, fourth] = segments;
  return (
    first === "api" ||
    (first === "files" && segments.length === 2) ||
    (first === "studio-icons" && segments.length === 2) ||
    (segments.length === 4 &&
      first !== undefined &&
      isBusinessSlug(first) &&
      second === "booking" &&
      third !== undefined &&
      fourth === "ics")
  );
}

/** Next's own not-found route: rendered on the server, status 404. */
export const NOT_FOUND_PATH = "/_not-found";

/**
 * An address that leads nowhere: "not-a-page" for a business with no booking
 * page, "booking-link" for a manage link whose token the API does not know.
 */
type MissingAddress = "not-a-page" | "booking-link";

/**
 * A full page load of an address whose page would call notFound() while it
 * renders. Next 16 then sends an empty error document that only fills in with
 * JavaScript; answering here instead gets a page rendered on the server with
 * status 404. Client navigations (the `RSC` header) keep the page's own
 * answer, which the browser renders. A path with a dot may be a file
 * (`/robots.txt`) and is left to the routes.
 *
 * - `/<slug>`: "not-a-page" for a business with no booking page.
 * - `/<slug>/booking/<token>`: "not-a-page" for a business with none, and
 *   "booking-link" for a token the API does not know (the manage page explains
 *   that one itself, with the business's name).
 */
async function missingAddress(
  request: NextRequest
): Promise<MissingAddress | null> {
  if (
    !(request.method === "GET" || request.method === "HEAD") ||
    request.headers.has("rsc")
  ) {
    return null;
  }
  const segments = request.nextUrl.pathname.split("/").filter(Boolean);
  const [slug, booking, token] = segments;
  if (slug === undefined || slug.includes(".") || isReservedSlug(slug)) {
    return null;
  }
  const isBusinessPage = segments.length === 1;
  const isManagePage =
    segments.length === 3 &&
    booking === "booking" &&
    token !== undefined &&
    !token.includes(".");
  if (!(isBusinessPage || isManagePage)) {
    return null;
  }
  if (
    !isBusinessSlug(slug) ||
    (await storefrontExists(slug, request.headers)) === false
  ) {
    return "not-a-page";
  }
  if (isManagePage && token !== undefined) {
    return (await bookingLinkExists(token, request.headers, slug)) === false
      ? "booking-link"
      : null;
  }
  return null;
}

/**
 * Routing only: a missing session cookie on /studio goes to sign-in, and a
 * booking address with no business or no booking answers with status 404.
 * Public pages (the home page and each business's booking page) pass through.
 * Who may see which organisation's data is decided by FastAPI on every call.
 */
export async function proxy(request: NextRequest) {
  const csp = contentSecurityPolicyNonceHeaders({
    app: "bookings",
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
  // Report-Only while the app is not enforced) and puts it on its own
  // scripts; the studio layout reads it for the theme boot script.
  const forwarded = csp[0];
  if (forwarded) {
    requestHeaders.set(forwarded.key, forwarded.value);
  }
  const response = await route(request, requestHeaders);
  for (const { key, value } of csp) {
    response.headers.set(key, value);
  }
  // A signed-in person's page holds their name, email and phone: no shared
  // cache or back-forward cache may keep it for someone else.
  const isDocument = !isHandlerPath(request.nextUrl.pathname);
  if (
    isDocument &&
    sessionTokenFrom(request.cookies, env.BOOKINGS_SESSION_COOKIE_NAME)
  ) {
    response.headers.set("Cache-Control", PRIVATE_NO_STORE);
  }
  if (isDocument && csp.length > 0 && !response.headers.has("location")) {
    // Stop Cloudflare's HTML rewrites, whose scripts carry no nonce.
    response.headers.set(
      "Cache-Control",
      noTransformCacheControl(response.headers.get("Cache-Control"))
    );
  }
  return response;
}

/**
 * Addresses that end in a redirect to the auth app (another origin). The
 * content security policy's connect-src does not name that origin, so the
 * browser must reach them by a full page load, never by a Next client fetch
 * (the `RSC` header, `_rsc` parameter): #2348.
 */
export const FULL_PAGE_ONLY_PATHS: readonly string[] = [
  "/signin",
  "/auth/start",
];

/**
 * A client fetch (prefetch, soft navigation, or a redirect followed after a
 * Server Action) of a full-page-only address gets a plain, non-RSC answer.
 * Next's router then loads the address as a full page itself, so the
 * cross-origin redirect is a navigation and connect-src is never consulted.
 */
function fullPageOnly(request: NextRequest): NextResponse | null {
  if (
    !(
      (request.headers.has("rsc") ||
        request.nextUrl.searchParams.has("_rsc")) &&
      FULL_PAGE_ONLY_PATHS.includes(request.nextUrl.pathname)
    )
  ) {
    return null;
  }
  return new NextResponse("Load this address as a full page.", {
    status: 200,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "text/plain; charset=utf-8",
    },
  });
}

async function route(
  request: NextRequest,
  requestHeaders: Headers
): Promise<NextResponse> {
  const forward = { request: { headers: requestHeaders } };
  const fullPage = fullPageOnly(request);
  if (fullPage) {
    return fullPage;
  }
  const { pathname, search } = request.nextUrl;
  if (!isProtectedPath(pathname)) {
    const missing = await missingAddress(request);
    if (missing === "not-a-page") {
      return NextResponse.rewrite(new URL(NOT_FOUND_PATH, request.url), {
        ...forward,
        status: 404,
      });
    }
    if (missing === "booking-link") {
      // The manage page words a dead link itself, because it can name the
      // business; only the status is set here.
      return NextResponse.rewrite(request.nextUrl, { ...forward, status: 404 });
    }
    return NextResponse.next(forward);
  }
  if (!sessionTokenFrom(request.cookies, env.BOOKINGS_SESSION_COOKIE_NAME)) {
    const signInUrl = new URL("/signin", request.url);
    signInUrl.searchParams.set("returnTo", `${pathname}${search}`);
    return NextResponse.redirect(signInUrl);
  }
  return NextResponse.next(forward);
}

/** Skip static assets so JS/CSS chunks are not redirected to sign-in. */
export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico|runtime-env\\.js).*)"],
};
