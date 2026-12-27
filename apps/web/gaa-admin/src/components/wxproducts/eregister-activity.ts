import { authGetUserMe } from "@barrelsgd/api-client";
import { useCallback, useRef } from "react";

/** Typing is told to the server at most this often. */
const TOLD_EVERY_MS = 5 * 60_000;
/** Without an answer it is told again after this time. */
const TRY_AGAIN_MS = 30_000;

/**
 * Typing makes no request, so the idle timeout (#2915) ended the session of somebody
 * who was still typing, and what was typed went with the page. Call this for each
 * change that a person makes: it asks for something small that counts as activity.
 * A form that nobody touches still ends on time, and the absolute limit is the same.
 */
export function useTypingCounts(): () => void {
  const next = useRef(0);
  return useCallback(() => {
    const now = Date.now();
    if (now < next.current) return;
    next.current = now + TOLD_EVERY_MS;
    const again = () => {
      next.current = now + TRY_AGAIN_MS;
    };
    authGetUserMe({ throwOnError: false })
      .then(({ error }) => {
        if (error) again();
      })
      .catch(again);
  }, []);
}
