import { flush } from "@sentry/nextjs";
import { isCloudflareWorker } from "@/lib/runtime";

/** How long a Worker may keep sending queued Sentry events after the response. */
const FLUSH_TIMEOUT_MS = 2000;

/**
 * On Workers the isolate may stop as soon as the response is sent, which drops
 * Sentry events still queued. Ask the platform to keep it alive until they are
 * sent. A no-op on Node.js (the Docker service) and in the browser.
 */
export function flushSentryAfterResponse(): void {
  if (!isCloudflareWorker()) {
    return;
  }
  import("@opennextjs/cloudflare")
    .then(({ getCloudflareContext }) => {
      getCloudflareContext().ctx.waitUntil(flush(FLUSH_TIMEOUT_MS));
    })
    .catch(() => {
      // Outside a request there is no context to extend; the event is best effort.
    });
}
