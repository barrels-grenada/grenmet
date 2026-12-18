// Staging-only Worker entry (wrangler.jsonc env.staging.main, #3638). Production
// keeps `.open-next/worker.js` and never loads this file. It applies the staging
// password gate to every path, static assets included (assets.run_worker_first),
// marks every response noindex, then hands the request to the OpenNext Worker.
import worker from "./.open-next/worker.js";
import { stagingGate, withStagingHeaders } from "./src/lib/staging-gate.ts";

export {
  BucketCachePurge,
  DOQueueHandler,
  DOShardedTagCache,
} from "./.open-next/worker.js";

export default {
  async fetch(request, env, ctx) {
    const denied = await stagingGate(request, env.STAGING_BASIC_AUTH);
    if (denied) return denied;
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
