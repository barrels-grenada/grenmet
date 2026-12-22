// Staging-only Worker entry (wrangler.jsonc env.staging.main, #3638). Production
// uses `body-limit-worker.mjs` and never loads this file. Access is one
// Cloudflare Access gate in front of the Worker; this entry marks every
// response noindex, static assets included (assets.run_worker_first), and
// hands the request to the OpenNext Worker, with request bodies capped at the
// app limit (413 above it, #2351).
import { withRequestBodyLimit } from "@barrelsgd/ui/lib/request-body-limit";
import worker from "./.open-next/worker.js";
import { GMSDASH_BODY_LIMIT_BYTES as LIMIT } from "./src/lib/body-limit.ts";
import { withStagingHeaders } from "./src/lib/staging-headers.ts";

export {
  BucketCachePurge,
  DOQueueHandler,
  DOShardedTagCache,
} from "./.open-next/worker.js";

const limitedWorker = withRequestBodyLimit(
  (request, env, ctx) => worker.fetch(request, env, ctx),
  LIMIT
);

export default {
  async fetch(request, env, ctx) {
    // With run_worker_first the asset layer no longer answers by itself: serve a
    // matching static file here (headers from public/_headers still apply).
    if (request.method === "GET" || request.method === "HEAD") {
      const asset = await env.ASSETS.fetch(request);
      if (asset.status !== 404) return withStagingHeaders(asset);
      await asset.body?.cancel();
    }
    return withStagingHeaders(await limitedWorker(request, env, ctx));
  },
};
