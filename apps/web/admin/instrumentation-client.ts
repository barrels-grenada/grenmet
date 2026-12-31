// First import: zod must be in jitless mode before any schema parse (no eval).
import "@/lib/zod-jitless";
import { onPublicEnv, readPublicEnv } from "@barrelsgd/ui/lib/public-env";
import {
  scrubSentryEvent,
  scrubSentryTransaction,
  sentryDataCollection,
  sentryIgnoredSpans,
  sentryTraceLifecycle,
} from "@barrelsgd/ui/lib/sentry-privacy";

// Sentry is only loaded when this environment has a DSN. The DSN comes from
// /runtime-env.js at run time (issue #1019), and this file runs before
// beforeInteractive scripts, so the check waits for it.
let sentryEnabled = false;

onPublicEnv(() => {
  sentryEnabled = Boolean(readPublicEnv("NEXT_PUBLIC_SENTRY_DSN"));
  if (!sentryEnabled) return;
  import("@sentry/nextjs")
    .then(({ init }) => {
      init({
        dsn: readPublicEnv("NEXT_PUBLIC_SENTRY_DSN"),
        environment:
          readPublicEnv("NEXT_PUBLIC_SENTRY_ENVIRONMENT") ?? "development",
        release: readPublicEnv("NEXT_PUBLIC_RELEASE"),
        tracesSampleRate: 0,
        traceLifecycle: sentryTraceLifecycle,
        dataCollection: sentryDataCollection,
        ignoreSpans: sentryIgnoredSpans,
        beforeSend: scrubSentryEvent,
        beforeSendTransaction: scrubSentryTransaction,
        debug: false,
        ignoreErrors: ["ResizeObserver loop limit exceeded"],
      });
    })
    .catch(() => {
      // Monitoring must never break the page: if it fails to load, carry on.
      sentryEnabled = false;
    });
});

export const onRouterTransitionStart = async (
  href: string,
  navigationType: string
): Promise<void> => {
  if (!sentryEnabled) return;
  try {
    const { captureRouterTransitionStart } = await import("@sentry/nextjs");
    captureRouterTransitionStart(href, navigationType);
  } catch {
    // A page change never depends on monitoring.
  }
};
