import type { ErrorEvent, ErrorHint } from "./sentry-privacy";
import { scrubSentryEvent } from "./sentry-privacy";

const WINDOW_MS = 60 * 60 * 1000;
const MAX_PER_FAULT = 3;
const MAX_TOTAL = 10;
const MAX_LOG_LINES = 20;
const MAX_LOG_LENGTH = 200;
const LINE_BREAK = /[\n\r\u2028\u2029]/u;
const CONTROL_CHARACTERS = /\p{C}|[\u2028\u2029]/gu;

/**
 * The same error type from the same line is one fault. The message is left out:
 * it can differ per request, and such requests would use up the hour.
 */
function faultKey(event: ErrorEvent): string {
  const exception = event.exception?.values?.at(-1);
  // A message of several lines can add frames of its own: count by type only.
  if (LINE_BREAK.test(exception?.value ?? "")) return exception?.type ?? "";
  const frames = exception?.stacktrace?.frames;
  // A failed fetch always ends inside Node.js. The last own frame is better,
  // though for API calls it is probably the shared client, not its caller.
  const frame = frames?.findLast((item) => item.in_app) ?? frames?.at(-1);
  return [exception?.type, frame?.filename, frame?.lineno, frame?.colno].join(
    "|"
  );
}

/**
 * `beforeSend` for a server: removes private data, then limits what one process
 * sends per hour. With the API down, every page view fails several times; without
 * a limit one busy hour uses up the month's Sentry allowance and later faults
 * are lost. `log` gets the place of a fault that was not sent; the edge runtime
 * has no server log to write to and passes none.
 */
export function createServerBeforeSend(
  log?: (line: string) => void,
  now: () => number = Date.now
) {
  let windowStart = now();
  let total = 0;
  const perFault = new Map<string, number>();
  const reported = new Set<string>();

  return <T extends ErrorEvent>(event: T, hint?: ErrorHint): T | null => {
    // Before scrubbing, which removes the message the key looks at.
    const key = faultKey(event);
    const scrubbed = scrubSentryEvent(event, hint);
    if (now() - windowStart >= WINDOW_MS) {
      windowStart = now();
      total = 0;
      perFault.clear();
      reported.clear();
    }
    const seen = perFault.get(key) ?? 0;
    if (total >= MAX_TOTAL || seen >= MAX_PER_FAULT) {
      // One line per fault and hour; the place in the code, never the message.
      if (reported.size < MAX_LOG_LINES && !reported.has(key)) {
        reported.add(key);
        const place = key.replace(CONTROL_CHARACTERS, "");
        log?.(
          `Sentry limit reached, not sending: ${place.slice(0, MAX_LOG_LENGTH)}\n`
        );
      }
      return null;
    }
    total += 1;
    perFault.set(key, seen + 1);
    return scrubbed;
  };
}
