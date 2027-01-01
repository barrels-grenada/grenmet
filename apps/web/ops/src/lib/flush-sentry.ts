import { flush } from "@sentry/nextjs";

/** How long the Worker may keep sending queued Sentry events after the response. */
const FLUSH_TIMEOUT_MS = 2000;

/**
 * Ops runs on Workers, where the isolate may stop as soon as the response is
 * sent and drop Sentry events still queued. Ask the platform to keep it alive
 * until they are sent. Without a Worker context (local Next.js) it does nothing.
 */
export function flushSentryAfterResponse(): void {
  import("@opennextjs/cloudflare")
    .then(({ getCloudflareContext }) => {
      getCloudflareContext().ctx.waitUntil(flush(FLUSH_TIMEOUT_MS));
    })
    .catch(() => {
      // No request context to extend; the event is best effort.
    });
}
