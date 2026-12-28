import type { RefObject } from "react";
import { useLayoutEffect, useRef } from "react";

/**
 * Keeps the keyboard's place while a form is locked to save. A browser takes the focus
 * from a control that becomes disabled and gives it to the page, so the next Tab starts
 * somewhere else. When the lock ends, the control that had the focus gets it back, or
 * `place` when that control is gone or still locked. Focus that went somewhere else in
 * the meantime, such as to a code field, stays there.
 */
export function useKeepFocus(
  locked: boolean,
  place?: RefObject<HTMLElement | null>
): void {
  const held = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (locked) {
      // The browser lets go only when it draws, so the control still has it here.
      held.current =
        active instanceof HTMLElement && active !== document.body
          ? active
          : null;
      return;
    }
    const before = held.current;
    held.current = null;
    if (!before || active !== document.body) return;
    before.focus({ preventScroll: true });
    if (document.activeElement === document.body) {
      place?.current?.focus({ preventScroll: true });
    }
  }, [locked, place]);
}
