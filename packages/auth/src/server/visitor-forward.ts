// Pure helper (no server-only import) so it can be unit tested. The logic is
// shared with the apps: @barrelsgd/api-client/visitor.
import { isIP } from "node:net";
import { visitorAddress } from "@barrelsgd/api-client/visitor";
import { isCloudflareWorker } from "./cloudflare-worker";

export { visitorAddressFromForwardedFor } from "@barrelsgd/api-client/visitor";

/**
 * The visitor address to forward to the API: `cf-connecting-ip` on Cloudflare
 * Workers (set by the platform; null without it), otherwise the right-most
 * `x-forwarded-for` entry the trusted proxies appended.
 */
export function visitorAddressFromHeaders(
  incoming: { get: (name: string) => string | null },
  hops: number
): string | null {
  return visitorAddress(incoming, hops, isCloudflareWorker());
}

/**
 * The `x-forwarded-for` and `x-real-ip` headers for a call to the API.
 *
 * Behind our own proxy the incoming pair is copied: the proxy wrote it. On
 * Cloudflare Workers no proxy of ours rewrites it, so neither is copied.
 * `x-real-ip` is set from `cf-connecting-ip` instead, because Cloudflare builds
 * the API's `cf-connecting-ip` from a Worker's `x-real-ip` on a same-zone call
 * and then writes `x-forwarded-for` itself.
 */
export function addressHeaders(incoming: {
  get: (name: string) => string | null;
}): Record<string, string> {
  if (isCloudflareWorker()) {
    const connecting = incoming.get("cf-connecting-ip")?.trim();
    return connecting && isIP(connecting) ? { "x-real-ip": connecting } : {};
  }
  const copied: Record<string, string> = {};
  for (const name of ["x-forwarded-for", "x-real-ip"]) {
    const value = incoming.get(name);
    if (value) {
      copied[name] = value;
    }
  }
  return copied;
}
