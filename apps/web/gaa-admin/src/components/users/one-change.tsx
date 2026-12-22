"use client";

import type { ReactNode } from "react";
import {
  createContext,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";

interface OneChange {
  readonly busy: readonly string[];
  readonly mark: (section: string, busy: boolean) => void;
}

const OneChangeContext = createContext<OneChange | null>(null);

/**
 * One change at a time in a dialog with several sections (#2274). While the change of
 * one section is sent or waits for its code, the buttons of all of them are locked. So
 * a refusal that arrives late can never open a second code box, or take the focus from
 * the first while somebody types.
 */
export function OneChangeAtATime({
  children,
}: {
  readonly children: ReactNode;
}) {
  const [busy, setBusy] = useState<readonly string[]>([]);
  const mark = useCallback((section: string, on: boolean) => {
    setBusy((current) => {
      if (current.includes(section) === on) return current;
      return on
        ? [...current, section]
        : current.filter((item) => item !== section);
    });
  }, []);
  const value = useMemo(() => ({ busy, mark }), [busy, mark]);
  return <OneChangeContext value={value}>{children}</OneChangeContext>;
}

/**
 * Give it whether this section's change is sent or waits for its code. True while that
 * is so for any section of the dialog: lock the button that starts a change. Outside
 * such a dialog it answers for this section alone.
 */
export function useOneChange(own: boolean): boolean {
  const dialog = useContext(OneChangeContext);
  const section = useId();
  const mark = dialog?.mark;
  useLayoutEffect(() => {
    mark?.(section, own);
  }, [mark, own, section]);
  useLayoutEffect(() => () => mark?.(section, false), [mark, section]);
  return own || (dialog?.busy.length ?? 0) > 0;
}
