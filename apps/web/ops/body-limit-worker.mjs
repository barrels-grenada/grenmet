// Worker entry (wrangler.jsonc main, #2351). Caps request bodies before they
// reach OpenNext. Photos and selected forms get more room through the session
// and origin filter. Roll back by pointing `main` at `.open-next/worker.js`.
// The asset layer answers static requests before this Worker runs.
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
