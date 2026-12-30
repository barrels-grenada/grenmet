import {
  scrubSentryTransaction,
  sentryDataCollection,
  sentryIgnoredSpans,
  sentryTraceLifecycle,
} from "@barrelsgd/ui/lib/sentry-privacy";
import { createServerBeforeSend } from "@barrelsgd/ui/lib/sentry-server-limit";
import { init } from "@sentry/nextjs";

init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT ?? "development",
  release: process.env.NEXT_PUBLIC_RELEASE,
  tracesSampleRate: 0,
  traceLifecycle: sentryTraceLifecycle,
  dataCollection: sentryDataCollection,
  ignoreSpans: sentryIgnoredSpans,
  beforeSend: createServerBeforeSend((line) => process.stderr.write(line)),
  beforeSendTransaction: scrubSentryTransaction,
  debug: false,
});
