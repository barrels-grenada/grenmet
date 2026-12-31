import { readPublicEnv } from "@barrelsgd/ui/lib/public-env";
import type { Instrumentation } from "next";
import { flushSentryAfterResponse } from "@/lib/flush-sentry";

// Sentry is only loaded when a DSN is configured — keeps the SDK out of the
// dev compile graph entirely when running locally without Sentry. Also runs on
// Cloudflare Workers (ADR-0073), where the Next.js SDK loads in workerd.
const SENTRY_ENABLED = Boolean(readPublicEnv("NEXT_PUBLIC_SENTRY_DSN"));

export async function register() {
  if (!SENTRY_ENABLED) return;

  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("../sentry.server.config");
  }

  if (process.env.NEXT_RUNTIME === "edge") {
    await import("../sentry.edge.config");
  }
}

export const onRequestError: Instrumentation.onRequestError = async (
  ...args
) => {
  if (!SENTRY_ENABLED) return;
  const { captureRequestError } = await import("@sentry/nextjs");
  captureRequestError(...args);
  flushSentryAfterResponse();
};
