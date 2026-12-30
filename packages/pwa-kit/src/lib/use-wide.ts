"use client";

import { useSyncExternalStore } from "react";

/** From here on two columns fit: a tablet, a computer, or a phone on its side. */
const WIDE = "(min-width: 48rem)";

function query(): MediaQueryList | null {
  // Older browsers and test pages may lack matchMedia: they get the phone layout.
  return typeof window !== "undefined" &&
    typeof window.matchMedia === "function"
    ? window.matchMedia(WIDE)
    : null;
}

function subscribe(listener: () => void): () => void {
  const media = query();
  media?.addEventListener("change", listener);
  return () => media?.removeEventListener("change", listener);
}

/**
 * True where two columns fit (Tailwind's `md`). Only for a part that is a
 * different thing on a phone, such as a basket in a sheet or beside the products.
 * Everything else changes with `md:` classes.
 */
export function useWide(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => query()?.matches ?? false,
    () => false
  );
}
