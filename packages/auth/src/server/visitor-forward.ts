// Pure helper (no server-only import) so it can be unit tested. The logic is
// shared with the apps: @barrelsgd/api-client/visitor.
import { visitorAddress } from "@barrelsgd/api-client/visitor";
import { isCloudflareWorker } from "./cloudflare-worker";

export { visitorAddressFromForwardedFor } from "@barrelsgd/api-client/visitor";

/**
 * The visitor address to forward to the API: `cf-connecting-ip` on Cloudflare
 * Workers (set by the platform), otherwise the right-most `x-forwarded-for`
 * entry the trusted proxies appended.
 */
export function visitorAddressFromHeaders(
  incoming: { get: (name: string) => string | null },
  hops: number
): string | null {
  return visitorAddress(incoming, hops, isCloudflareWorker());
}
