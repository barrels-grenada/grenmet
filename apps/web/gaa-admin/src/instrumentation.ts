import { readPublicEnv } from "@barrelsgd/ui/lib/public-env";
import type { Instrumentation } from "next";
import { flushSentryAfterResponse } from "@/lib/flush-sentry";

// The Sentry runtime configs are only loaded when a DSN is configured, so
// local runs without Sentry never initialise the SDK. The `@sentry/nextjs`
// package itself is still imported statically here (through `flushSentryAfterResponse`);
// it does nothing until initialised. Also runs on Cloudflare Workers (ADR-0073),
// where the Next.js SDK loads in workerd.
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
