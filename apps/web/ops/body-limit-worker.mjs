// Worker entry (wrangler.jsonc main, #2351). Caps request bodies at the app
// limit (413 above it; larger for a photo, signing an inspection, saving a tenancy check or sending a security report, from a signed-in person), in front of
// the OpenNext Worker. Roll back by pointing `main` at
// `.open-next/worker.js`. Static files are still
// answered by the asset layer before this Worker runs.
import { withRequestBodyLimit } from "@barrelsgd/ui/lib/request-body-limit";
import worker from "./.open-next/worker.js";
import { mayBeLarge, photoBodyLimit } from "./src/lib/photo-rules.ts";
import {
  PROXY_BODY_LIMIT_BYTES as LIMIT,
  largeFormBodyLimit,
} from "./src/lib/proxy-body-limit.ts";

export {
  BucketCachePurge,
  DOQueueHandler,
  DOShardedTagCache,
} from "./.open-next/worker.js";

export default {
  fetch: (request, env, ctx) =>
    withRequestBodyLimit(
      (limited, limitedEnv, limitedCtx) =>
        worker.fetch(limited, limitedEnv, limitedCtx),
      photoBodyLimit(request, env.OPS_SESSION_COOKIE_NAME) ??
        (mayBeLarge(request, env.OPS_SESSION_COOKIE_NAME)
          ? largeFormBodyLimit(request)
          : undefined) ??
        LIMIT
    )(request, env, ctx),
};
