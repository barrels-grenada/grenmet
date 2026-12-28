import { reportError } from "@/lib/report-error";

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
 * `reportError` for a read that a page can do without. Use it wherever open pages repeat
 * the read, so that an outage doesn't fill Sentry's allowance.
 */
export function reportReadError(error: unknown, area: string): void {
  if (isDue(error, area)) reportError(error, area);
}
