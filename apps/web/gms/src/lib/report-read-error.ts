import { reportError } from "@/lib/report-error";

/** One report a minute of the same error is enough to raise the alarm. */
const REPORT_EVERY_MS = 60_000;
export const MAX_REPORTED_KINDS = 100;
const reported = new Map<string, number>();

export function readErrorKind(error: unknown): string {
  if (!(error instanceof Error)) {
    return JSON.stringify([
      typeof error,
      typeof error === "object" || typeof error === "function"
        ? undefined
        : String(error),
    ]);
  }
  const { cause } = error;
  const code =
    cause && typeof cause === "object" && "code" in cause ? cause.code : null;
  return JSON.stringify([
    error.name,
    error.message,
    typeof code === "string" || typeof code === "number" ? code : null,
  ]);
}

/**
 * Whether the server may report this now. In an outage every open page asks again and
 * again, and each failed read would be an event. In the browser everything is reported.
 */
function isDue(error: unknown, area: string): boolean {
  if (typeof window !== "undefined") return true;
  const key = `${area}: ${readErrorKind(error)}`;
  const now = performance.now();
  const last = reported.get(key);
  if (last !== undefined && now - last < REPORT_EVERY_MS) return false;
  if (reported.size >= MAX_REPORTED_KINDS) {
    for (const [kind, seenAt] of reported) {
      if (now - seenAt >= REPORT_EVERY_MS) reported.delete(kind);
    }
    if (reported.size >= MAX_REPORTED_KINDS) return false;
  }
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
