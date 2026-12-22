// Worker entry (wrangler.jsonc main, #2351). Bounds request bodies on Ops in front
// of the OpenNext Worker, which reads a whole body before the app runs. Roll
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
