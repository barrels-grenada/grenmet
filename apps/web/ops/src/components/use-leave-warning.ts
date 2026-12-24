"use client";

import type { RefObject } from "react";
import { useEffect } from "react";
import { unsaved } from "@/lib/unsaved";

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

/**
 * While `open`, this page holds something that leaving would lose. Safari on an
 * iPhone never asks before a page is left, so a link shows `where` it is instead.
 */
export function useLeaveWarning(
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
      where.current?.focus();
    };
    unsaved.add(held);
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", stop, true);
    return () => {
      unsaved.delete(held);
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", stop, true);
    };
  }, [open, where]);
}
