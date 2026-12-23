"use client";

import { useSyncExternalStore } from "react";

const TICK_MS = 1000;

/**
 * When this browser first showed a page read at a given moment. Ages count from
 * here, so a wrong clock on the computer does no harm, and a page that the
 * router keeps and shows again (Back) is as old as it really is.
 */
const firstShown = new Map<number, number>();

function clock(readAt: number): number {
  const now = Date.now();
  const shown = firstShown.get(readAt) ?? now;
  firstShown.set(readAt, shown);
  return readAt + Math.max(0, now - shown);
}

function subscribe(changed: () => void) {
  const timer = window.setInterval(changed, TICK_MS);
  // A hidden tab ticks slowly. Be right at once when it is seen again.
  document.addEventListener("visibilitychange", changed);
  return () => {
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", changed);
  };
}

/**
 * What `read` makes of the present time on a page that the server read at
 * `readAt` (epoch ms). It counts in the browser and asks the server nothing.
 * `read` must return a plain value; the page redraws only when that changes.
 */
export function usePageClock<T extends string | number | boolean | null>(
  readAt: number,
  read: (now: number) => T
): T {
  return useSyncExternalStore(
    subscribe,
    () => read(clock(readAt)),
    () => read(readAt)
  );
}
