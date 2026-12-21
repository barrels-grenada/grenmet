// Staging-only Worker entry (wrangler.jsonc env.staging.main, #3638). Production
// keeps `.open-next/worker.js` and never loads this file. Access is one
// Cloudflare Access gate in front of the Worker; this entry only marks every
// response noindex, static assets included (assets.run_worker_first), and
// hands the request to the OpenNext Worker.
import worker from "./.open-next/worker.js";
import { withStagingHeaders } from "./src/lib/staging-headers.ts";

export {
  BucketCachePurge,
  DOQueueHandler,
  DOShardedTagCache,
} from "./.open-next/worker.js";

export default {
  async fetch(request, env, ctx) {
    // With run_worker_first the asset layer no longer answers by itself: serve a
    // matching static file here (headers from public/_headers still apply).
    if (request.method === "GET" || request.method === "HEAD") {
      const asset = await env.ASSETS.fetch(request);
      if (asset.status !== 404) return withStagingHeaders(asset);
      await asset.body?.cancel();
    }
    return withStagingHeaders(await worker.fetch(request, env, ctx));
  },
};
