import { isOffline } from "@barrelsgd/ui/lib/not-sent";
import { onlineManager } from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";

/** After this long, what is sent is no longer what the person pressed for. */
export const PRESS_LASTS_MS = 15_000;

export type ReadFirst<T> =
  | { end: "read"; value: T }
  /** Nothing may be sent any more, also when the read is answered later. */
  | { end: "closed" | "late" | "lost" | "offline" };

/**
 * For a press that has to read something before it sends. React Query holds a read
 * without signal and goes on with it when the signal is back, minutes or hours later,
 * and what follows the read would then go out by itself. Here the press ends when there
 * is no signal, when it goes away, after 15 seconds, and when the component is gone.
 */
export function useReadBeforeSending() {
  const open = useRef<AbortController | null>(null);
  useEffect(() => {
    const here = new AbortController();
    open.current = here;
    return () => here.abort();
  }, []);

  return useCallback(<T>(read: () => Promise<T>): Promise<ReadFirst<T>> => {
    const here = open.current?.signal;
    if (!here || here.aborted) return Promise.resolve({ end: "closed" });
    if (isOffline(onlineManager.isOnline())) {
      return Promise.resolve({ end: "offline" });
    }
    const pressed = Date.now();
    return new Promise((resolve, reject) => {
      const close = () => finish(() => resolve({ end: "closed" }));
      const timer = setTimeout(
        () => finish(() => resolve({ end: "late" })),
        PRESS_LASTS_MS
      );
      const unsubscribe = onlineManager.subscribe((online) => {
        if (!online) finish(() => resolve({ end: "lost" }));
      });
      here.addEventListener("abort", close);
      function finish(settle: () => void) {
        clearTimeout(timer);
        unsubscribe();
        here?.removeEventListener("abort", close);
        settle();
      }
      read().then(
        (value) =>
          finish(() =>
            // A computer that slept did not count the seconds.
            resolve(
              Date.now() - pressed > PRESS_LASTS_MS
                ? { end: "late" }
                : { end: "read", value }
            )
          ),
        (error: unknown) => finish(() => reject(error))
      );
    });
  }, []);
}
