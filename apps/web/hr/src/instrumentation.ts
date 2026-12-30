import { captureRequestError } from "@sentry/nextjs";
import { flushSentryAfterResponse } from "@/lib/flush-sentry";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("../sentry.server.config");
  }

  if (process.env.NEXT_RUNTIME === "edge") {
    await import("../sentry.edge.config");
  }
}

export async function onRequestError(
  ...args: Parameters<typeof captureRequestError>
): Promise<void> {
  captureRequestError(...args);
  await flushSentryAfterResponse();
}
