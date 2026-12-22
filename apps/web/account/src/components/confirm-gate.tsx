"use client";

import type { ReactNode } from "react";
import { useCallback, useRef, useState } from "react";
import { ConfirmItsYou } from "@/components/confirm-its-you";
import type { GuardedResult } from "@/lib/security-types";

/** A guarded result that is not a request to confirm. */
export type Settled<T> = Exclude<GuardedResult<T>, { status: "confirm" }>;

/** The one change that waits for "Confirm it's you". */
interface Held {
  readonly again: () => Promise<void>;
  readonly message: string;
  readonly turn: number;
}

/**
 * Inline "Confirm it's you" for a security change (#3083). `run` calls the change;
 * when the API wants a fresh confirmation it shows the confirm box on the page, and
 * once that is accepted it runs the same change again, so nothing is retyped and
 * no one is signed out. `onSettled` gets every other result, including the one from
 * the second run. `onRejected` handles a failed call on either run.
 *
 * One change at a time: lock the button that starts it while `locked` is true. Where
 * two forms share a gate, call `drop` when one opens or closes: a change that waits
 * must never run from the other one.
 */
export function useConfirmGate({
  hasPassword,
  twoStep,
}: {
  readonly hasPassword: boolean;
  readonly twoStep: boolean;
}): {
  /** Ends a change that waits for its confirmation, without running it. */
  readonly drop: () => void;
  readonly gate: ReactNode;
  /** A change is running or waits for its confirmation. */
  readonly locked: boolean;
  readonly run: <T>(
    task: () => Promise<GuardedResult<T>>,
    onSettled: (result: Settled<T>) => void,
    onRejected: (error: unknown) => void
  ) => Promise<void>;
  readonly running: boolean;
} {
  const [held, setHeld] = useState<Held | null>(null);
  const [running, setRunning] = useState(false);
  // Goes up with every run and every drop: what an older turn asks for is stale.
  const turn = useRef(0);

  const drop = useCallback(() => {
    turn.current += 1;
    setHeld(null);
  }, []);

  const run = useCallback(
    async <T,>(
      task: () => Promise<GuardedResult<T>>,
      onSettled: (result: Settled<T>) => void,
      onRejected: (error: unknown) => void
    ): Promise<void> => {
      drop();
      const mine = turn.current;
      setRunning(true);
      try {
        const result = await task();
        // A change that went through is told even when its form was closed meanwhile.
        // A refusal or a failure is not: it would show in another form.
        if (result.status === "ok") onSettled(result);
        else if (turn.current === mine) {
          if (result.status === "confirm") {
            setHeld({
              again: () => run(task, onSettled, onRejected),
              message: result.message,
              turn: mine,
            });
          } else onSettled(result);
        }
      } catch (error) {
        if (turn.current === mine) onRejected(error);
      } finally {
        setRunning(false);
      }
    },
    [drop]
  );

  const gate = held ? (
    <ConfirmItsYou
      hasPassword={hasPassword}
      message={held.message}
      // A check that ends after its form was closed runs nothing.
      onConfirmed={() =>
        turn.current === held.turn ? held.again() : undefined
      }
      twoStep={twoStep}
    />
  ) : null;

  return { drop, gate, locked: running || held !== null, run, running };
}
