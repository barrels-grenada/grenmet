import { createReportError } from "@barrelsgd/ui/lib/report-error";
import { captureException } from "@sentry/nextjs";
import { flushSentryAfterResponse } from "@/lib/flush-sentry";

/** One report a minute of the same error is enough to raise the alarm. */
const REPORT_EVERY_MS = 60_000;
const MOST_KEPT = 100;
const reported = new Map<string, number>();

/**
 * Whether the server may report this now. In an outage every open page asks again and
 * again, and each failed read would be an event. In the browser everything is reported.
 */
function isDue(error: unknown, area: string): boolean {
  if (typeof window !== "undefined") return true;
  const key = `${area}: ${error instanceof Error ? error.message : String(error)}`;
  const now = performance.now();
  const last = reported.get(key);
  if (last !== undefined && now - last < REPORT_EVERY_MS) return false;
  if (reported.size >= MOST_KEPT) reported.clear();
  reported.set(key, now);
  return true;
}

/**
 * Report an error that was caught and turned into a fallback UI or response.
 * Errors that are rethrown reach Sentry through the error boundaries and
 * `onRequestError`, so only call this where the error is swallowed.
 */
export const reportError = createReportError((error, context) => {
  if (!isDue(error, context.tags.area)) return;
  const eventId = captureException(error, context);
  flushSentryAfterResponse();
  return eventId;
});
