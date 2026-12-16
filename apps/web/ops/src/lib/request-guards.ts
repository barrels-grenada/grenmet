import { getRequestOrigin } from "@barrelsgd/auth/server";

/**
 * Cookies are SameSite=Lax and host-only, but other *.barrels.gd hosts are the
 * same site, so a change must come from this host's own pages. A missing Origin
 * is refused too: browsers send it on every cross-origin and form POST.
 */
export function isSameOrigin(headers: Headers): boolean {
  const origin = headers.get("origin");
  return origin !== null && origin === getRequestOrigin(headers);
}
