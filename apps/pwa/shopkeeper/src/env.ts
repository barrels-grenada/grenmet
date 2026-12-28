// Typed environment for Shop Keeper. The only place that reads `process.env`.
// Every value has a safe default and a bad value falls back.

const DEFAULT_SITE_URL = "https://shopkeeper.barrels.gd";
const LOCAL_HOSTS: readonly string[] = ["localhost", "127.0.0.1"];

function originOf(value: string | undefined, fallback: string): string {
  const raw = value?.trim() || fallback;
  try {
    return new URL(raw).origin;
  } catch {
    return fallback;
  }
}

/**
 * The API origin, or null when it is unset or unsafe. Only https, or plain http
 * on this machine for development. Null means "not connected": nothing is called.
 */
export function apiOriginOf(value: string | undefined): string | null {
  const raw = value?.trim();
  if (!raw) {
    return null;
  }
  try {
    const url = new URL(raw);
    const local =
      url.protocol === "http:" && LOCAL_HOSTS.includes(url.hostname);
    return url.protocol === "https:" || local ? url.origin : null;
  } catch {
    return null;
  }
}

const DEFAULT_AUTH_URL = "https://auth.barrels.gd";

/**
 * The sign-in site's origin (ADR-0086): https, or plain http on this machine for
 * development. A bad or missing value falls back to the production address.
 */
export function authOriginOf(value: string | undefined): string {
  return apiOriginOf(value) ?? DEFAULT_AUTH_URL;
}

export interface AppEnv {
  /** Origin of the FastAPI service, or null when not connected. */
  readonly API_URL: string | null;
  /** Origin of auth.barrels.gd, where people sign in. */
  readonly AUTH_URL: string;
  /** Keep the app's own files on the phone (public/sw.js). Off in development, where files change. */
  readonly OFFLINE_SHELL: boolean;
  /** Public origin of the app, used for page metadata. Fixed: not configurable. */
  readonly SITE_URL: string;
}

export function parseEnv(source: Record<string, string | undefined>): AppEnv {
  return {
    SITE_URL: originOf(undefined, DEFAULT_SITE_URL),
    API_URL: apiOriginOf(source.API_URL),
    AUTH_URL: authOriginOf(source.AUTH_URL),
    OFFLINE_SHELL: source.NODE_ENV === "production",
  };
}

// Next.js inlines NEXT_PUBLIC_ values only when they are read by this exact
// property access, so the name must stay literal here.
export const env = parseEnv({
  API_URL: process.env.NEXT_PUBLIC_API_URL,
  AUTH_URL: process.env.NEXT_PUBLIC_AUTH_URL,
  NODE_ENV: process.env.NODE_ENV,
});
