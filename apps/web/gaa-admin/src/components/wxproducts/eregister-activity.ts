import { authGetUserMe } from "@barrelsgd/api-client";
import { useCallback, useRef } from "react";
import { backgroundClient } from "./eregister-send";

/** Typing is told to the server at most this often. */
const TOLD_EVERY_MS = 5 * 60_000;
/** Without an answer it is told again after this time. */
const TRY_AGAIN_MS = 30_000;
/** An answer that took longer no longer says who is signed in now. */
const ANSWER_WITHIN_MS = 10_000;

/**
 * Typing makes no request, so the idle timeout (#2915) ended the session of somebody
 * who was still typing, and what was typed went with the page. Call this for each
 * change that a person makes: it asks for something small that counts as activity.
 * A form that nobody touches still ends on time, and the absolute limit is the same.
 *
 * It first asks, without being counted, who is signed in: typing in this page is no
 * activity of somebody else who signed in in another tab. A browser can stop a tab in
 * the background, and its timers with it, so the clock is read as well.
 */
export function useTypingCounts(userId: string): () => void {
  const next = useRef(0);
  return useCallback(() => {
    const now = Date.now();
    if (now < next.current) return;
    next.current = now + TOLD_EVERY_MS;
    const again = () => {
      next.current = now + TRY_AGAIN_MS;
    };
    const tell = async () => {
      const { data, error } = await authGetUserMe({
        client: backgroundClient,
        signal: AbortSignal.timeout(ANSWER_WITHIN_MS),
        throwOnError: false,
      });
      if (error || !data) return again();
      if (data.id !== userId) return;
      if (Date.now() - now > ANSWER_WITHIN_MS) return again();
      const told = await authGetUserMe({
        signal: AbortSignal.timeout(ANSWER_WITHIN_MS),
        throwOnError: false,
      });
      if (told.error) again();
    };
    tell().catch(again);
  }, [userId]);
}
