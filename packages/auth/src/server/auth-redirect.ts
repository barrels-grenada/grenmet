import type { AuthConfig } from "../types";
import { isCloudflareWorker } from "./cloudflare-worker";

export function getSafeLocalReturnTo(
  returnTo: string | null | undefined
): string | null {
  if (!returnTo) return null;

  const value = returnTo.trim();
  if (!value) return null;

  if (!value.startsWith("/")) {
    return null;
  }

  try {
    const base = "https://return.invalid";
    return new URL(value, base).origin === base ? value : null;
  } catch {
    return null;
  }
}

export function getRequestOrigin(requestHeaders: Headers): string {
  // On Cloudflare Workers the forwarded-host and forwarded-proto headers come
  // straight from the visitor. Cloudflare sets the Host to the name it routed,
  // and a Worker is only reached over https.
  const forwarded = !isCloudflareWorker();
  const host =
    (forwarded ? requestHeaders.get("x-forwarded-host") : null) ??
    requestHeaders.get("host");
  const protocol =
    (forwarded ? requestHeaders.get("x-forwarded-proto") : null) ??
    (host?.startsWith("localhost") ? "http" : "https");

  return host ? `${protocol}://${host}` : "http://localhost:3000";
}

/**
 * True when the request's Origin header is this host's own origin. Cookies are
 * SameSite=Lax, but other *.barrels.gd hosts are the same site, so a state
 * change (such as logout) must come from this host's own pages. A missing
 * Origin is refused: browsers send it on every cross-origin and form POST.
 */
export function isSameOrigin(requestHeaders: Headers): boolean {
  const origin = requestHeaders.get("origin");
  return origin !== null && origin === getRequestOrigin(requestHeaders);
}

export function buildSharedSignInUrl(
  config: AuthConfig,
  input: { origin: string; returnTo?: string | null }
): string {
  const authUrl = new URL(config.authAppUrl);
  const returnPath = getSafeLocalReturnTo(input.returnTo) ?? "/";

  authUrl.searchParams.set("app", config.appName);
  authUrl.searchParams.set(
    "returnTo",
    new URL(returnPath, input.origin).toString()
  );

  return authUrl.toString();
}
