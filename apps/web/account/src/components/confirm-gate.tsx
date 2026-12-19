"use client";

import type { ReactNode } from "react";
import { useCallback, useRef, useState } from "react";
import { ConfirmItsYou } from "@/components/confirm-its-you";
import type { GuardedResult } from "@/lib/security-types";

/** A guarded result that is not a request to confirm. */
export type Settled<T> = Exclude<GuardedResult<T>, { status: "confirm" }>;

/**
 * Inline "Confirm it's you" for a security change (#3083). `run` calls the change;
 * when the API wants a fresh confirmation it shows the confirm box on the page, and
 * once that is accepted it runs the same change again, so nothing is retyped and
 * no one is signed out. `onSettled` gets every other result, including the one from
 * the second run. `gate` is the box to render (null while nothing is asked).
 */
export function useConfirmGate({
  hasPassword,
  twoStep,
}: {
  readonly hasPassword: boolean;
  readonly twoStep: boolean;
}): {
  readonly gate: ReactNode;
  readonly run: <T>(
    task: () => Promise<GuardedResult<T>>,
    onSettled: (result: Settled<T>) => void
  ) => Promise<void>;
} {
  const [asked, setAsked] = useState<string | null>(null);
  const again = useRef<(() => void) | null>(null);

  const run = useCallback(
    async <T,>(
      task: () => Promise<GuardedResult<T>>,
      onSettled: (result: Settled<T>) => void
    ): Promise<void> => {
      const result = await task();
      if (result.status === "confirm") {
        again.current = () => {
          run(task, onSettled);
        };
        setAsked(result.message);
        return;
      }
      onSettled(result);
    },
    []
  );

  const gate =
    asked === null ? null : (
      <ConfirmItsYou
        hasPassword={hasPassword}
        message={asked}
        onConfirmed={() => {
          const next = again.current;
          again.current = null;
          setAsked(null);
          next?.();
        }}
        twoStep={twoStep}
      />
    );

  return { gate, run };
}
