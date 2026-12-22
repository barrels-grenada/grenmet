// Worker entry (wrangler.jsonc main, #2351). Caps request bodies at the app
// limit (413 above it), in front of the OpenNext Worker. Roll
// back by pointing `main` at `.open-next/worker.js`. Static files are still
// answered by the asset layer before this Worker runs.
import { withRequestBodyLimit } from "@barrelsgd/ui/lib/request-body-limit";
import worker from "./.open-next/worker.js";
import { PROXY_BODY_LIMIT_BYTES as LIMIT } from "./src/lib/proxy-body-limit.ts";

export {
  BucketCachePurge,
  DOQueueHandler,
  DOShardedTagCache,
} from "./.open-next/worker.js";

export default {
  fetch: withRequestBodyLimit(
    (request, env, ctx) => worker.fetch(request, env, ctx),
    LIMIT
  ),
};
