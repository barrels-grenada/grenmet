import type { AuthConfig } from "@barrelsgd/auth";
import { env } from "@/lib/env";

/** Registry key in apps/api/fastapi/src/auth/apps.py (ADR-0017). */
export const APP_NAME = "gmsdash";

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
    sessionCookieName: env.GMSDASH_SESSION_COOKIE_NAME,
  };
}

/**
 * Where Log out lands (ADR-0017). Returning straight to the app would sign the
 * browser back in through the live account session, so auth explains first.
 */
export function getSignedOutUrl({
  all = false,
}: {
  all?: boolean;
} = {}): string {
  const url = new URL("/signed-out", getAuthConfig().authAppUrl);
  url.searchParams.set("app", APP_NAME);
  if (all) url.searchParams.set("all", "1");
  return url.toString();
}
