import "server-only";
import { unstable_noStore as noStore } from "next/cache";
import { isCloudflareWorker } from "@/lib/runtime";
import type { SharedAnswer } from "@/lib/shared-answers";
import { sharedAnswers } from "@/lib/shared-answers";

/** How long visitors share one answer: nobody notices it on a reading. */
export const SHARED_FOR_MS = 8000;

/** A failure is shared too, briefly: a service that is down gets no request per visitor. */
const FAILURE_FOR_MS = 2000;

/** Keys can hold a month from the address, so the store must stay small. */
const MAX_ENTRIES = 200;

/** What the store gives up first: no real answer, then anything; the oldest of each. */
function leastNeeded(): string | undefined {
  const keys = [...sharedAnswers.keys()];
  return keys.find((key) => sharedAnswers.get(key)?.failed) ?? keys[0];
}

interface SharedOptions<T> {
  /** A good answer is shared for the full time, any other for two seconds. */
  isGood: (value: T) => boolean;
}

/**
 * One read of a public, same-for-everyone answer for all visitors of the next
 * seconds, so a storm day costs the API one lookup instead of one per page view.
 *
 * - Never for anything that names a warning or an alert in effect (`cap.ts`, the
 *   products and the outlook in `products.ts`): it must go as soon as it is over.
 *   So never for words that people write (the forecast, notes, posts and stories):
 *   they can name one. Measurements and lists of pictures can't.
 * - Never for anything that depends on who asks: `read` may use no cookie, header
 *   or token, and `key` must name everything that changes the answer.
 * - The time counts from the start of the read, so a slow answer is not kept longer.
 * - A failed read is never replaced by an older answer: an outage shows as one.
 */
export async function sharedRead<T>(
  key: string,
  read: () => Promise<T>,
  { isGood }: SharedOptions<T>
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
  // A clock that was set back must not keep an answer for longer.
  const inTime =
    known && now < known.until && now >= known.until - SHARED_FOR_MS;
  if (inTime) return known.answer as Promise<T>;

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
    if (!isGood(value)) {
      entry.failed = true;
      entry.until = Math.min(entry.until, Date.now() + FAILURE_FOR_MS);
    }
    return value;
  } catch (error) {
    forget();
    throw error;
  }
}
