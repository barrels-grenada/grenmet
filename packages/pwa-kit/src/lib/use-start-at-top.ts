"use client";

import { useEffect } from "react";

/**
 * Shows a screen that replaced another one from its top. The page keeps its
 * scroll position by itself, so a short screen would open at its end.
 */
export function useStartAtTop(): void {
  useEffect(() => {
    document.documentElement.scrollTop = 0;
  }, []);
}
