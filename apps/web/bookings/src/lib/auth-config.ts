import type { AuthConfig } from "@barrelsgd/auth";
import { env } from "@/env";

/**
 * Registry key in apps/api/fastapi/src/auth/apps.py (ADR-0017). The key is not
 * registered yet: sign-in cannot complete until the API adds `bookings`.
 */
export const APP_NAME = "bookings";

function trimTrailingSlash(value: string): string {
  return value.endsWith("/") ? value.slice(0, -1) : value;
}

export function getAuthConfig(): AuthConfig {
  const prefix = env.AUTH_API_V1_STR.trim() || "/api/v1";
  return {
    appName: APP_NAME,
    authApiBaseUrl: trimTrailingSlash(env.AUTH_API_URL),
    authApiPrefix: prefix.startsWith("/") ? prefix : `/${prefix}`,
    authAppUrl: trimTrailingSlash(env.AUTH_APP_URL),
    trustedWebSecret: env.TRUSTED_WEB_SECRET,
    visitorProxyHops: env.VISITOR_IP_PROXY_HOPS,
    sessionCookieName: env.BOOKINGS_SESSION_COOKIE_NAME,
  };
}

/** Auth's page after a sign-out: it says whether this browser is still signed in. */
export function getSignedOutUrl(): string {
  const url = new URL("/signed-out", getAuthConfig().authAppUrl);
  url.searchParams.set("app", APP_NAME);
  return url.toString();
}

/** The same page for a sign-out that was not confirmed: it says so and offers it again. */
export function getSignOutFailedUrl(): string {
  const url = new URL(getSignedOutUrl());
  url.searchParams.set("done", "not-ended");
  return url.toString();
}
