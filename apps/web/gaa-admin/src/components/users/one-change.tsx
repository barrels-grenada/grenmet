"use client";

import type { ReactNode } from "react";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { reportError } from "@/lib/report-error";

interface OneChange {
  /** Keeps the dialog locked until the function it returns is called. */
  readonly hold: () => () => void;
  /** A change is under way in some section: lock what starts or alters one. */
  readonly locked: boolean;
  /** Runs the change of a button, unless another one is under way. */
  readonly start: (change: () => Promise<unknown>) => void;
}

const OneChangeContext = createContext<OneChange | null>(null);

/**
 * Runs `change`, then `done`: also when it throws at once or is refused. A section says
 * itself what went wrong, so only a fault that it did not expect ends up here.
 */
export function runToTheEnd(change: () => unknown, done?: () => void) {
  new Promise((resolve) => {
    resolve(change());
  })
    .catch((error: unknown) => {
      reportError(error, "one-change");
      toast.error(
        "Something went wrong. Check whether this change was made before you try it again."
      );
    })
    .finally(done);
}

/**
 * One change at a time in a dialog with several sections (#2274). A change is under way
 * from the press until its last answer, with the wait for its code in between. So there
 * is never a second code box, and a late refusal cannot take the focus from somebody
 * who types a code for something else. Inside another one it shares the lock of that.
 */
export function OneChangeAtATime({
  children,
}: {
  readonly children: ReactNode;
}) {
  const outer = useContext(OneChangeContext);
  const held = useRef(0);
  const [locked, setLocked] = useState(false);
  const hold = useCallback(() => {
    let mine = true;
    held.current += 1;
    setLocked(true);
    return () => {
      if (!mine) return;
      mine = false;
      held.current -= 1;
      setLocked(held.current > 0);
    };
  }, []);
  const start = useCallback(
    (change: () => Promise<unknown>) => {
      // The count decides, not the last render: two presses in one moment start one.
      if (held.current > 0) return;
      runToTheEnd(change, hold());
    },
    [hold]
  );
  const own = useMemo(() => ({ hold, locked, start }), [hold, locked, start]);
  return <OneChangeContext value={outer ?? own}>{children}</OneChangeContext>;
}

/** For a section: `start` its changes, and lock its controls while `locked`. */
export function useOneChange(): OneChange {
  const change = useContext(OneChangeContext);
  if (!change) throw new Error("useOneChange needs OneChangeAtATime around it");
  return change;
}

/** For the code prompt, which other screens show without such a lock. */
export function useHoldOneChange(): OneChange["hold"] | undefined {
  return useContext(OneChangeContext)?.hold;
}
