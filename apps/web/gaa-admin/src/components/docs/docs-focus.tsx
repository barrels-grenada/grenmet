"use client";

import { MAIN_CONTENT_ID } from "@barrelsgd/ui/components/ui/skip-link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

/**
 * Focuses the page itself, without scrolling. Returns false, which tells a
 * closing dialog to leave the focus where this put it (given an element, it
 * would focus the first link inside instead).
 */
export function focusPage(): false {
  document.getElementById(MAIN_CONTENT_ID)?.focus({ preventScroll: true });
  return false;
}

/**
 * Moves focus to the page after a move to another one (menu, search, previous
 * and next, links in the text), so the keyboard and a screen reader carry on
 * from it instead of from the top of the window. Not on the first load.
 */
export function DocsFocus() {
  const pathname = usePathname();
  const shown = useRef(pathname);
  useEffect(() => {
    if (shown.current === pathname) {
      return;
    }
    shown.current = pathname;
    focusPage();
  }, [pathname]);
  return null;
}
