/**
 * True when Next's router (not a browser navigation) is asking: the `RSC`
 * header (soft navigation, prefetch) or the `_rsc` query parameter.
 */
export function isClientFetch(request: {
  headers: { has: (name: string) => boolean };
  url: string;
}): boolean {
  return (
    request.headers.has("rsc") || new URL(request.url).searchParams.has("_rsc")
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
