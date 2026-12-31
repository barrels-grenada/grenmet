"use client";

import { useSyncExternalStore } from "react";

const TICK_MS = 1000;

/** More than this between the two clocks: one jumped, or the computer slept. */
const JUMP_MS = 1000;

interface Shown {
  /** Time passed up to the moment of `steady` and `wall`. */
  before: number;
  /** The highest time given out. It never goes back. */
  passed: number;
  /** performance.now(): cannot be set, but can stand still in sleep. */
  steady: number;
  /** Date.now(): goes on in sleep, but jumps when somebody sets the clock. */
  wall: number;
}

/**
 * Time passed since this browser first showed a page read at a given moment.
 * So a wrong clock on the computer does no harm, and a page that the router
 * keeps and shows again (Back) is as old as it really is.
 */
const shownPages = new Map<number, Shown>();

function clock(readAt: number): number {
  const wall = Date.now();
  const steady = performance.now();
  const page = shownPages.get(readAt) ?? { before: 0, passed: 0, steady, wall };
  shownPages.set(readAt, page);
  const byWall = wall - page.wall;
  const bySteady = steady - page.steady;
  // The larger one: a clock set back must never make an old page look newer.
  const passed = page.before + Math.max(byWall, bySteady);
  if (Math.abs(byWall - bySteady) > JUMP_MS) {
    // Count on from here, or a sleep after a clock set back would be missed.
    page.before = passed;
    page.steady = steady;
    page.wall = wall;
  }
  page.passed = Math.max(page.passed, passed);
  return readAt + page.passed;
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
