import { readPublicEnv } from "@barrelsgd/ui/lib/public-env";
import {
  scrubSentryTransaction,
  sentryDataCollection,
  sentryIgnoredSpans,
  sentryTraceLifecycle,
} from "@barrelsgd/ui/lib/sentry-privacy";
import { createServerBeforeSend } from "@barrelsgd/ui/lib/sentry-server-limit";
import { init } from "@sentry/nextjs";

init({
  dsn: readPublicEnv("NEXT_PUBLIC_SENTRY_DSN"),
  environment: readPublicEnv("NEXT_PUBLIC_SENTRY_ENVIRONMENT") ?? "development",
  release: readPublicEnv("NEXT_PUBLIC_RELEASE"),
  tracesSampleRate: 0,
  traceLifecycle: sentryTraceLifecycle,
  dataCollection: sentryDataCollection,
  ignoreSpans: sentryIgnoredSpans,
  beforeSend: createServerBeforeSend((line) => process.stderr.write(line)),
  beforeSendTransaction: scrubSentryTransaction,
  debug: false,
});
