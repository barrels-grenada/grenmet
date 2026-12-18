import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import r2IncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/r2-incremental-cache";

// ADR-0073 phase 3 (#4265). The incremental cache lives in R2 (binding
// NEXT_INC_CACHE_R2_BUCKET in wrangler.jsonc) so statically rendered pages and
// `fetch` cache entries survive between requests and deploys. No queue or tag
// cache yet. Every HR page is rendered per request (layout.tsx, CSP nonce).
export default {
  ...defineCloudflareConfig({
    incrementalCache: r2IncrementalCache,
  }),
  // `next build` plus a copy of the instrumentation chunks OpenNext misses.
  buildCommand: "node scripts/build-for-workers.mjs",
};
