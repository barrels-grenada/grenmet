import { createReportError } from "@barrelsgd/ui/lib/report-error";
import { captureException } from "@sentry/nextjs";
import { flushSentryAfterResponse } from "@/lib/flush-sentry";

/**
 * Report an error that was caught and turned into a fallback UI or response.
 * Errors that are rethrown reach Sentry through the error boundaries and
 * `onRequestError`, so only call this where the error is swallowed.
 */
export const reportError = createReportError((error, context) => {
  const eventId = captureException(error, context);
  flushSentryAfterResponse();
  return eventId;
});
