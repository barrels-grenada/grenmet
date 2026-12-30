import type { ErrorEvent } from "./sentry-privacy";
import { scrubSentryEvent } from "./sentry-privacy";

const WINDOW_MS = 60 * 60 * 1000;
const MAX_PER_FAULT = 3;
const MAX_TOTAL = 10;

/** The same error from the same line is one fault, whatever page it was on. */
function faultKey(event: ErrorEvent): string {
  const exception = event.exception?.values?.at(-1);
  const frame = exception?.stacktrace?.frames?.at(-1);
  return [
    exception?.type,
    exception?.value,
    frame?.filename,
    frame?.lineno,
    frame?.colno,
  ].join("|");
}

/**
 * `beforeSend` for a server: removes private data, then limits what one process
 * sends per hour. With the API down, every page view fails several times; without
 * a limit one busy hour uses up the month's Sentry allowance and later faults
 * are lost.
 */
export function createServerBeforeSend(now: () => number = Date.now) {
  let windowStart = now();
  let total = 0;
  const perFault = new Map<string, number>();

  return <T extends ErrorEvent>(event: T): T | null => {
    const scrubbed = scrubSentryEvent(event);
    if (now() - windowStart >= WINDOW_MS) {
      windowStart = now();
      total = 0;
      perFault.clear();
    }
    const key = faultKey(scrubbed);
    const seen = perFault.get(key) ?? 0;
    if (total >= MAX_TOTAL || seen >= MAX_PER_FAULT) return null;
    total += 1;
    perFault.set(key, seen + 1);
    return scrubbed;
  };
}
