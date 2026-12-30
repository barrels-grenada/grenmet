import { getRequestOrigin } from "@barrelsgd/auth/server";

/**
 * Cookies are SameSite=Lax and host-only, but other *.barrels.gd hosts are the
 * same site, so a sign-out must come from this host's own pages. A missing
 * Origin is refused too: browsers send it on every cross-origin and form POST.
 * Same rule as the account app (`apps/web/account/src/lib/request-guards.ts`).
 */
export function isSameOrigin(headers: Headers): boolean {
  const origin = headers.get("origin");
  return origin !== null && origin === getRequestOrigin(headers);
}
