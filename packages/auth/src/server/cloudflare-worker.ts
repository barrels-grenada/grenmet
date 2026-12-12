// Pure helper (no server-only import) so it can be unit tested.
import { hasWorkersRuntimeFlag } from "./env";

/**
 * True when the server runs inside Cloudflare Workers (OpenNext, ADR-0073),
 * where `NEXT_RUNTIME` still says "nodejs". workerd sets `navigator.userAgent`
 * to "Cloudflare-Workers"; Node.js 24 sets it to "Node.js/<major>". Either
 * signal is enough: `wrangler.jsonc` also sets `BARRELS_RUNTIME=workers`, so a
 * compatibility flag that removed `navigator` cannot make a Worker look like
 * Node.js and trust forwarded headers (#3329).
 */
export function isCloudflareWorker(): boolean {
  if (
    typeof navigator !== "undefined" &&
    navigator.userAgent === "Cloudflare-Workers"
  ) {
    return true;
  }
  return hasWorkersRuntimeFlag();
}
