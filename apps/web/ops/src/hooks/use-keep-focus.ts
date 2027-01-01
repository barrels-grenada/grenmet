import type { RefObject } from "react";
import { useLayoutEffect, useRef } from "react";

/** Remember the focused control before a save disables it. */
export function useKeepFocus(
  locked: boolean,
  place?: RefObject<HTMLElement | null>
): () => void {
  const held = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (locked) return;
    const before = held.current;
    held.current = null;
    const active = document.activeElement;
    if (!before || (active !== document.body && active !== place?.current)) {
      return;
    }
    before.focus({ preventScroll: true });
    if (document.activeElement === document.body) {
      place?.current?.focus({ preventScroll: true });
    }
  }, [locked, place]);

  return () => {
    const active = document.activeElement;
    held.current =
      active instanceof HTMLElement && active !== document.body ? active : null;
  };
}
