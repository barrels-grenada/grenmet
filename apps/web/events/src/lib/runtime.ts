import { hasWorkersRuntimeFlag } from "@/lib/env.runtime";

/**
 * True when the server runs inside Cloudflare Workers (OpenNext, ADR-0073),
 * where `NEXT_RUNTIME` still says "nodejs". workerd sets `navigator.userAgent`
 * to "Cloudflare-Workers"; Node.js 24 sets it to "Node.js/<major>". Either
 * signal is enough: `wrangler.jsonc` also sets `BARRELS_RUNTIME=workers`, so a
 * compatibility flag that removed `navigator` cannot make a Worker look like
 * Node.js and trust forwarded headers (#3329). This app keeps a copy of
 * packages/auth's helper (importing it here pulls in server-only).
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
