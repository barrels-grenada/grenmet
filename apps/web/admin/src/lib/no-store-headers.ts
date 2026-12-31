/**
 * Invoice pages show money and personal data, and the devices page a one-time
 * pairing code: never store them in a cache, and (because the browser's
 * back/forward cache is a cache) keep them out of it.
 */
export function noStoreHeaderRules() {
  return [
    {
      source: "/invoices/:path*",
      headers: [{ key: "Cache-Control", value: "no-store" }],
    },
    {
      source: "/devices/:path*",
      headers: [{ key: "Cache-Control", value: "no-store" }],
    },
  ];
}
