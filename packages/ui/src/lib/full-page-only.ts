/**
 * True when a script in the page (Next's prefetch or soft navigation, or the
 * redirect a Server Action follows) is asking, not a browser navigation.
 *
 * Next removes the `RSC` header and the `_rsc` parameter before a proxy runs
 * (`next/dist/server/web/adapter.js`), so in a proxy only the browser's own
 * `Sec-Fetch-Dest: empty` tells the two apart. The other two checks cover
 * callers that see the request unchanged.
 */
export function isClientFetch(request: {
  headers: {
    get: (name: string) => string | null;
    has: (name: string) => boolean;
  };
  url: string;
}): boolean {
  return (
    request.headers.get("sec-fetch-dest") === "empty" ||
    request.headers.has("rsc") ||
    new URL(request.url).searchParams.has("_rsc")
  );
}

/**
 * The answer for a client fetch of an address that ends in a redirect to
 * another origin (the Barrels sign-in host): a plain, non-RSC 200. Next's router
 * then loads the address as a full page, so the cross-origin hop is a
 * navigation and `connect-src` never sees it. `connect-src` is not widened.
 * Same fix as bookings (#2611) and gaa-admin (GRENMET-PRODUCTION-1S, #2348).
 */
export function fullPageOnlyResponse(): Response {
  return new Response("Load this address as a full page.", {
    status: 200,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "text/plain; charset=utf-8",
    },
  });
}
