import type { AuthConfig } from "@barrelsgd/auth";
import { env } from "@/lib/env";

/**
 * Registry key in apps/api/fastapi/src/auth/apps.py (ADR-0017). The site has no
 * account button; sign-in, and the sign-out beside it, exist only for forms that need an account, such as the
 * climate data request.
 */
export const APP_NAME = "weather";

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
    sessionCookieName: env.WEATHER_SESSION_COOKIE_NAME,
  };
}
