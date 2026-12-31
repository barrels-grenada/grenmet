// Worker entry (wrangler.jsonc main, #2351). Caps request bodies at the app
// limit (413 above it; larger where a document is uploaded), in front of the
// OpenNext Worker. Roll
// back by pointing `main` at `.open-next/worker.js`. Static files are still
// answered by the asset layer before this Worker runs.
import { withRequestBodyLimit } from "@barrelsgd/ui/lib/request-body-limit";
import worker from "./.open-next/worker.js";
import { bodyLimitFor } from "./src/lib/body-limit.ts";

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
      bodyLimitFor(new URL(request.url).pathname)
    )(request, env, ctx),
};
