// Pure helper (no server-only import) so it can be unit tested.
import { isIP } from "node:net";
import { isCloudflareWorker } from "./cloudflare-worker";

/**
 * The visitor address from x-forwarded-for, counted from the right: each proxy
 * in front of this host appends the peer it saw, so `hops` entries from the end
 * is the visitor. Entries further left are visitor-controlled and never read.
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
 * The visitor address to forward to the API. On Cloudflare Workers the platform
 * sets `cf-connecting-ip` itself and overwrites any value the visitor sent, so
 * it is the visitor; it is never read anywhere else, where a visitor could
 * forge it. Otherwise (and when it is not an address) the right-most
 * `x-forwarded-for` entry the trusted proxies appended is used.
 */
export function visitorAddressFromHeaders(
  incoming: { get: (name: string) => string | null },
  hops: number
): string | null {
  if (isCloudflareWorker()) {
    const connecting = incoming.get("cf-connecting-ip")?.trim();
    if (connecting && isIP(connecting)) {
      return connecting;
    }
  }
  return visitorAddressFromForwardedFor(incoming.get("x-forwarded-for"), hops);
}
