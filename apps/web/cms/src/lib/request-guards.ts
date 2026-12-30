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

/**
 * A request that another site made with the editor's session. A person who opens a page
 * from elsewhere is not one: a browser marks the way back from Google's sign-in, or a
 * link in an email, as `cross-site` too. Such a page load is a GET without an Origin;
 * a form that another site posts here always carries one.
 */
export function isFromAnotherSite(
  headers: Headers,
  ownOrigin: string
): boolean {
  const origin = headers.get("origin");
  if (origin) return origin !== ownOrigin;
  const opensPage =
    headers.get("sec-fetch-mode") === "navigate" &&
    headers.get("sec-fetch-dest") === "document";
  return headers.get("sec-fetch-site") === "cross-site" && !opensPage;
}
