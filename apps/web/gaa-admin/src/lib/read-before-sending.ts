import { isOffline } from "@barrelsgd/ui/lib/not-sent";
import { onlineManager } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useRef } from "react";

/** After this long, what is sent is no longer what the person pressed for. */
export const PRESS_LASTS_MS = 15_000;

export type ReadFirst<T> =
  | { end: "read"; value: T }
  /** Nothing may be sent any more, also when the read is answered later. */
  | { end: "closed" | "failed" | "late" | "lost" | "offline" };

/**
 * For a press that has to read something before it sends. The press ends when there is
 * no signal, when it goes away, after 15 seconds, and when the component is gone; the
 * page has to say so, also for "closed". The read is stopped then.
 *
 * The read has to be a direct call of the API client. React Query holds a read without
 * signal and goes on with it when the signal is back, minutes or hours later, and what
 * follows the read would then go out by itself.
 */
export function useReadBeforeSending() {
  const open = useRef<AbortController | null>(null);
  // The clean-up of useEffect can come later than the page is gone, and the read could
  // be answered in between.
  useLayoutEffect(() => {
    const here = new AbortController();
    open.current = here;
    return () => here.abort();
  }, []);

  return useCallback(
    <T>(read: (signal: AbortSignal) => Promise<T>): Promise<ReadFirst<T>> => {
      const here = open.current?.signal;
      if (!here || here.aborted) return Promise.resolve({ end: "closed" });
      if (isOffline(onlineManager.isOnline())) {
        return Promise.resolve({ end: "offline" });
      }
      const pressed = Date.now();
      const request = new AbortController();
      return new Promise((resolve) => {
        const close = () => finish({ end: "closed" });
        const timer = setTimeout(() => finish({ end: "late" }), PRESS_LASTS_MS);
        const unsubscribe = onlineManager.subscribe((online) => {
          if (!online) finish({ end: "lost" });
        });
        here.addEventListener("abort", close);
        function finish(how: ReadFirst<T>) {
          clearTimeout(timer);
          unsubscribe();
          here?.removeEventListener("abort", close);
          resolve(how);
          if (how.end !== "read") request.abort();
        }
        read(request.signal).then(
          (value) =>
            finish(
              // A computer that slept did not count the seconds.
              Date.now() - pressed > PRESS_LASTS_MS
                ? { end: "late" }
                : { end: "read", value }
            ),
          () => finish({ end: "failed" })
        );
      });
    },
    []
  );
}
