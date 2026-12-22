// The one visitor-address helper for Next servers that forward the visitor to
// the API (X-Visitor-IP + X-Visitor-Secret), so rate limits key on the visitor
// and not on the server. The API honours the pair only when the secret matches
// its TRUSTED_WEB_SECRET. Server only: import `@barrelsgd/api-client/visitor`,
// never from client code (it uses node:net). Worker detection stays with the
// caller, which passes `cloudflareWorker`.

/// <reference types="node" />

import { isIP } from "node:net";

export interface HeaderReader {
  get: (name: string) => string | null;
}

/**
 * The visitor address from x-forwarded-for, counted from the right: each proxy
 * in front of this server appends the peer it saw, so with `hops` trusted
 * proxies the visitor is `hops` entries from the end. Entries to the left can
 * be forged by the visitor and are never read. `hops` below 1 counts as 1, so a
 * bad setting can never select the left-most (forgeable) entry. null when
 * absent or not an IP.
 */
export function visitorAddressFromForwardedFor(
  forwardedFor: string | null,
  hops: number
): string | null {
  const entries = forwardedFor?.split(",").map((entry) => entry.trim()) ?? [];
  const picked = entries.at(-Math.max(hops, 1));
  return picked && isIP(picked) ? picked : null;
}

/**
 * The visitor address to forward. When `cloudflareWorker` is true the platform
 * sets cf-connecting-ip itself and overwrites any value the visitor sent, so it
 * is the only source: without one valid address there, the result is null.
 * Elsewhere it is never read (a visitor could forge it) and the right-most
 * x-forwarded-for entry the trusted proxies appended is used. x-real-ip is
 * deliberately not consulted: nothing here vouches for it.
 */
export function visitorAddress(
  incoming: HeaderReader,
  hops: number,
  cloudflareWorker: boolean
): string | null {
  if (cloudflareWorker) {
    const connecting = incoming.get("cf-connecting-ip")?.trim();
    return connecting && isIP(connecting) ? connecting : null;
  }
  return visitorAddressFromForwardedFor(incoming.get("x-forwarded-for"), hops);
}

export function visitorHeaders(
  incoming: HeaderReader,
  secret: string | undefined,
  hops: number,
  cloudflareWorker: boolean
): Record<string, string> {
  const address = visitorAddress(incoming, hops, cloudflareWorker);
  if (!(secret && address)) {
    return {};
  }
  return { "X-Visitor-IP": address, "X-Visitor-Secret": secret };
}
