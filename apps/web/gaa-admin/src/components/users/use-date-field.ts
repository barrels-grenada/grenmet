"use client";

import { useCallback, useRef, useState } from "react";

/**
 * A date that is typed only in part reads as an empty value, and empty means "no end"
 * in these forms. The field itself knows better (`validity.badInput`). Look at it when
 * it changes, at each key, when it is left and right before sending: a date that was
 * never whole changes no value, so no change event comes.
 */
export function useDateField() {
  const ref = useRef<HTMLInputElement>(null);
  const [unfinished, setUnfinished] = useState(false);
  /** True when the field holds a whole date, or nothing. */
  const check = useCallback(() => {
    const half = ref.current?.validity.badInput === true;
    setUnfinished(half);
    return !half;
  }, []);
  /** Takes away what was typed in part too: a new empty value alone does not. */
  const clear = useCallback(() => {
    if (ref.current) ref.current.value = "";
    setUnfinished(false);
  }, []);
  /** For a field that is drawn anew. */
  const reset = useCallback(() => setUnfinished(false), []);
  return { check, clear, ref, reset, unfinished };
}
