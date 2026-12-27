import "server-only";
import { unstable_noStore as noStore } from "next/cache";
import { isCloudflareWorker } from "@/lib/runtime";
import type { SharedAnswer } from "@/lib/shared-answers";
import { sharedAnswers } from "@/lib/shared-answers";

/**
 * How long visitors share one answer. With the API's own copy (5 s, dropped at
 * once when a warning is published or cancelled) a new, changed or cancelled
 * warning shows within 15 seconds: `PUBLIC_FEED_TTL_SECONDS` in
 * `apps/api/fastapi/src/cap/cache.py`.
 */
export const SHARED_FOR_MS = 8000;

/** A failure is shared too, briefly: a service that is down gets no request per visitor. */
const FAILURE_FOR_MS = 2000;

/** Keys can hold an identifier from the address, so the store must stay small. */
const MAX_ENTRIES = 200;

/** Answers about one warning go first: made-up identifiers never push out the rest. */
export const ONE_WARNING = "cap:alert:";

/** What the store gives up first: no real answer, one warning, anything; the oldest of each. */
function leastNeeded(): string | undefined {
  const keys = [...sharedAnswers.keys()];
  const warnings = keys.filter((key) => key.startsWith(ONE_WARNING));
  return (
    warnings.find((key) => sharedAnswers.get(key)?.failed) ??
    warnings[0] ??
    keys[0]
  );
}

interface SharedOptions<T> {
  /** A moment (epoch ms) at which a good answer stops being true, if known. */
  changesAt?: (value: T) => number | undefined;
  /** A good answer is shared for the full time, any other for two seconds. */
  isGood: (value: T) => boolean;
}

/**
 * One read of a public, same-for-everyone answer for all visitors of the next
 * seconds, so a storm day costs the API one lookup instead of one per page view.
 *
 * - Never for anything that depends on who asks: `read` may use no cookie, header
 *   or token, and `key` must name everything that changes the answer.
 * - The time counts from the start of the read, so a slow answer is not kept longer.
 * - A failed read is never replaced by an older answer: an outage shows as one.
 */
export async function sharedRead<T>(
  key: string,
  read: () => Promise<T>,
  { changesAt, isGood }: SharedOptions<T>
): Promise<T> {
  // A shared answer makes no request, which is what tells Next.js that a route is
  // dynamic. Without this mark such a page could be stored for good.
  try {
    noStore();
  } catch {
    // Building the page in advance: the read's own request ends that, as before.
    return read();
  }
  // workerd forbids awaiting another request's I/O.
  if (isCloudflareWorker()) return read();

  const now = Date.now();
  const known = sharedAnswers.get(key);
  if (known && now < known.until) return known.answer as Promise<T>;

  const answer = read();
  const entry: SharedAnswer = { answer, until: now + SHARED_FOR_MS };
  sharedAnswers.delete(key);
  sharedAnswers.set(key, entry);
  if (sharedAnswers.size > MAX_ENTRIES) {
    const key = leastNeeded();
    if (key !== undefined) sharedAnswers.delete(key);
  }
  const forget = () => {
    if (sharedAnswers.get(key) === entry) sharedAnswers.delete(key);
  };
  try {
    const value = await answer;
    if (isGood(value)) {
      const change = changesAt?.(value);
      // At least a second: the API's own copy can still hold what has just ended.
      if (change !== undefined)
        entry.until = Math.min(entry.until, Math.max(change, now + 1000));
    } else {
      entry.failed = true;
      entry.until = Math.min(entry.until, Date.now() + FAILURE_FOR_MS);
    }
    return value;
  } catch (error) {
    forget();
    throw error;
  }
}
