import {
  contentSecurityPolicyNonceHeaders,
  generateNonce,
  noTransformCacheControl,
} from "@barrelsgd/ui/lib/content-security-policy";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { env } from "@/lib/env";

/**
 * Sets the Content-Security-Policy per request with a fresh nonce (#2348,
 * `NONCE_APPS`): `script-src` has `'nonce-<n>' 'strict-dynamic'` and no
 * `'unsafe-inline'`. No routing: every page decides its own sign-in state.
 */
export function proxy(request: NextRequest) {
  const csp = contentSecurityPolicyNonceHeaders({
    app: "auth",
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
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  for (const { key, value } of csp) {
    response.headers.set(key, value);
  }
  if (request.nextUrl.pathname === "/google/callback") {
    // Next keeps cache headers already set by the proxy on route responses.
    response.headers.set("Cache-Control", "no-store");
  } else if (csp.length > 0) {
    // Stop Cloudflare's HTML rewrites (Email Obfuscation on the support
    // address), whose injected scripts carry no nonce and would be blocked.
    response.headers.set(
      "Cache-Control",
      noTransformCacheControl(response.headers.get("Cache-Control"))
    );
  }
  return response;
}

/** Skip static assets: they run no script and need no nonce. */
export const config = {
  matcher: [
    "/",
    "/((?!_next/static|_next/image|favicon\\.ico|runtime-env\\.js).*)",
  ],
};
