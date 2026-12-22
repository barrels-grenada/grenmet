import type { AuthConfig } from "../types";
import { isCloudflareWorker } from "./cloudflare-worker";
import { isProductionRuntime } from "./env";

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

/**
 * This request's own origin. A deployed app takes the name only from `Host`,
 * which is the name our proxy or Cloudflare routed to it; `x-forwarded-host`
 * can carry the visitor's value. Development keeps it, for port forwarding.
 */
export function getRequestOrigin(requestHeaders: Headers): string {
  // On Cloudflare Workers the forwarded-proto header comes straight from the
  // visitor, and a Worker is only reached over https.
  const worker = isCloudflareWorker();
  const host =
    (worker || isProductionRuntime()
      ? null
      : requestHeaders.get("x-forwarded-host")) ?? requestHeaders.get("host");
  const forwardedProto = worker
    ? null
    : requestHeaders.get("x-forwarded-proto");
  const defaultProtocol = host?.startsWith("localhost") ? "http" : "https";
  const protocol =
    forwardedProto === "http" || forwardedProto === "https"
      ? forwardedProto
      : defaultProtocol;

  if (host) return `${protocol}://${host}`;
  if (isProductionRuntime()) {
    throw new Error("The request has no Host, so its origin is unknown.");
  }
  return "http://localhost:3000";
}

/**
 * True when the request's Origin header is this host's own origin. Cookies are
 * SameSite=Lax, but other *.barrels.gd hosts are the same site, so a state
 * change (such as logout) must come from this host's own pages. A missing
 * Origin is refused: browsers send it on every cross-origin and form POST.
 */
export function isSameOrigin(requestHeaders: Headers): boolean {
  const origin = requestHeaders.get("origin");
  // Without a Host there is nothing to match: refused, not an error.
  if (
    origin === null ||
    !(requestHeaders.get("host") || !isProductionRuntime())
  )
    return false;
  return origin === getRequestOrigin(requestHeaders);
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
