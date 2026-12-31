import { captureRequestError } from "@sentry/nextjs";
import { flushSentryAfterResponse } from "@/lib/flush-sentry";

// Also runs on Cloudflare Workers (OpenNext, ADR-0073): the Next.js SDK loads
// in workerd, without its diagnostics-channel spans (tracing is off anyway).
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("../sentry.server.config");
  }

  if (process.env.NEXT_RUNTIME === "edge") {
    await import("../sentry.edge.config");
  }
}

export function onRequestError(
  ...args: Parameters<typeof captureRequestError>
): void {
  captureRequestError(...args);
  flushSentryAfterResponse();
}
