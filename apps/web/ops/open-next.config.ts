import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import r2IncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/r2-incremental-cache";

// ADR-0073 phase 3 (#2653). The incremental cache lives in R2 (binding
// NEXT_INC_CACHE_R2_BUCKET in wrangler.jsonc) so statically rendered pages and
// `fetch` cache entries survive between requests and deploys. No queue or tag
// cache yet: nothing in ops calls revalidateTag on a schedule. No build command
// override: `pnpm build` copies the MapLibre worker into public/ first, and ops has
// needed no copy of instrumentation chunks (gaa-admin and gmsdash use
// scripts/build-for-workers.mjs for those).
export default {
  ...defineCloudflareConfig({
    incrementalCache: r2IncrementalCache,
  }),
};
