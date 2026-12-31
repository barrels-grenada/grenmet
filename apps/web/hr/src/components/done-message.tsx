"use client";

import type { ReactNode } from "react";
import { useEffect, useRef } from "react";

/**
 * Says that something was saved. When the button that was pressed is gone, the
 * keyboard's place falls back to the top of the page; then it comes here instead.
 * Focus that is anywhere else stays where it is.
 */
export function DoneMessage({ children }: { children: ReactNode }) {
  const message = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const place = document.activeElement;
    if (!place || place === document.body) {
      message.current?.focus();
    }
  }, []);
  return (
    <p
      className="focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-4"
      ref={message}
      role="status"
      tabIndex={-1}
    >
      {children}
    </p>
  );
}
