import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import r2IncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/r2-incremental-cache";

// ADR-0073 phase 3 (#2653). The incremental cache lives in R2 (binding
// NEXT_INC_CACHE_R2_BUCKET in wrangler.jsonc) so statically rendered pages and
// `fetch` cache entries survive between requests and deploys. No queue or tag
// cache yet: nothing in ops calls revalidateTag on a schedule. No build command
// override: ops has no instrumentation chunks or MapLibre worker to copy (the
// gaa-admin and gmsdash builds need scripts/build-for-workers.mjs for those).
export default {
  ...defineCloudflareConfig({
    incrementalCache: r2IncrementalCache,
  }),
};
