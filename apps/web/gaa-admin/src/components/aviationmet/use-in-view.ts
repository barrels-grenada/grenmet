"use client";

import { useEffect, useRef } from "react";

/** The part of a screen, from its top, in which an opened detail is plainly seen. */
const SEEN_PART = 0.6;

/**
 * On a phone the detail of a desk stands below the lists, far off the screen: bring
 * it into view once it is there to see. Where it already shows, nothing moves.
 */
export function useInView(loaded: boolean) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!(loaded && ref.current)) return;
    const { top } = ref.current.getBoundingClientRect();
    if (top < 0 || top > window.innerHeight * SEEN_PART) {
      ref.current.scrollIntoView({ block: "start" });
    }
  }, [loaded]);
  return ref;
}
