"use client";

import type { RefObject } from "react";
import { useEffect } from "react";
import { unsaved, unsentPhotos } from "@/lib/unsaved";

/** Whether this press opens another page in the place of this one. */
function leaves(event: MouseEvent) {
  const link =
    event.target instanceof Element ? event.target.closest("a[href]") : null;
  if (!(link instanceof HTMLAnchorElement) || link.target === "_blank") {
    return false;
  }
  const { origin, pathname, search } = window.location;
  const samePage = link.href.startsWith(`${origin}${pathname}${search}#`);
  return !(samePage || event.ctrlKey || event.metaKey || event.shiftKey);
}

/** Brings it into view, also out of a part that was folded in meanwhile. */
function showAt(place: HTMLElement | null) {
  let fold = place?.closest("details");
  while (fold) {
    fold.open = true;
    fold = fold.parentElement?.closest("details");
  }
  place?.focus();
}

/**
 * While `open`, this page holds a photo that leaving would lose. Safari on an
 * iPhone never asks before a page is left, so a link shows `where` it is instead.
 */
export function useUnsentPhoto(
  open: boolean,
  where: RefObject<HTMLElement | null>
) {
  useEffect(() => {
    if (!open) return;
    const held = {};
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    const stop = (event: MouseEvent) => {
      if (!leaves(event)) return;
      event.preventDefault();
      event.stopPropagation();
      showAt(where.current);
    };
    unsaved.add(held);
    unsentPhotos.add(held);
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", stop, true);
    return () => {
      unsaved.delete(held);
      unsentPhotos.delete(held);
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", stop, true);
    };
  }, [open, where]);
}
