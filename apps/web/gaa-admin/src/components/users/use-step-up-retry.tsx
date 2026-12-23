"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import type { ReactNode, RefObject } from "react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { PayrollStepUpForm } from "../hr/payroll/payroll-step-up";
import { runToTheEnd, useHoldOneChange } from "./one-change";
import {
  STEP_UP_CANCELLED_MESSAGE,
  STEP_UP_NOT_MADE_MESSAGE,
} from "./superuser-action-error";

/** Sends the refused change again. Return its promise: the change ends with it. */
type Retry = () => unknown;

interface CancelOptions {
  /** Said instead of the usual line when cancelling means more than that. */
  cancelled?: string;
  /** Clears what the refused change left on the screen. */
  onCancel?: () => void;
}

/**
 * The GMS portal's step-up prompt for access writes (#4203). A superuser's role,
 * account or product-access change is refused with 403 `step_up_required` until
 * the session has a fresh authenticator code. The screen calls `ask(retry)` when
 * that happens; `prompt` then shows the same code form the payroll screens use
 * (`POST /auth/sessions/me/step-up`), and a correct code runs `retry` once.
 * Nothing is stored here and the refused action is not repeated on its own.
 * The person can also cancel: `retry` never runs and the form keeps its values.
 * What is shown must be what is sent: lock the fields while `waiting`, or read them
 * when `retry` runs, and give the form a `key` for whom or where the change is.
 * A refusal can arrive after the screen was closed, where nobody can answer: `ask` then
 * only says that the change was not made. Look at `isGone()` first to say it for whom,
 * and to say it for a second refusal too.
 */
export function useStepUpRetry(focusAfter?: RefObject<HTMLElement | null>): {
  ask: (retry: Retry, options?: CancelOptions) => void;
  cancel: () => void;
  /** What the Cancel button does, for a dialog that closes with the prompt open. */
  dismiss: () => void;
  /** The screen was closed: what is written on it now, nobody reads. */
  isGone: () => boolean;
  prompt: ReactNode;
  waiting: boolean;
} {
  const [pending, setPending] = useState<
    (CancelOptions & { id: number; retry: Retry }) | null
  >(null);
  // In a dialog that makes one change at a time, a waiting change is still under way.
  const hold = useHoldOneChange();
  const release = useRef<(() => void) | undefined>(undefined);
  // Each question gets a blank form, even if a retry asks again immediately.
  const current = useRef(0);
  const gone = useRef(false);
  const ask = useCallback(
    (retry: Retry, options?: CancelOptions) => {
      if (gone.current) {
        toast.info(STEP_UP_NOT_MADE_MESSAGE);
        return;
      }
      current.current += 1;
      release.current?.();
      release.current = hold?.();
      setPending({ ...options, id: current.current, retry });
    },
    [hold]
  );
  const cancel = useCallback(() => {
    current.current += 1;
    release.current?.();
    release.current = undefined;
    setPending(null);
  }, []);
  const focusPrompt = useCallback(
    (section: HTMLElement | null) => {
      if (!(section && focusAfter)) return;
      section.querySelector<HTMLInputElement>('input[name="code"]')?.focus();
      return () => {
        const active = document.activeElement;
        if (active === document.body || section.contains(active)) {
          focusAfter.current?.focus();
        }
      };
    },
    [focusAfter]
  );
  const isGone = useCallback(() => gone.current, []);
  // The change ends with the screen that asked for it.
  useLayoutEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      cancel();
    };
  }, [cancel]);
  function dismiss() {
    if (!pending) return;
    cancel();
    toast.info(pending.cancelled ?? STEP_UP_CANCELLED_MESSAGE);
    pending.onCancel?.();
  }
  const prompt = pending ? (
    <section
      aria-label="Confirm it's you"
      className="grid gap-2"
      key={pending.id}
      ref={focusPrompt}
    >
      <p className="text-sm" role="status">
        This change needs a fresh two-step check. Enter the code from your
        authenticator app and it will go ahead. Using your passkey leaves this
        page, so anything typed here is lost.
      </p>
      <PayrollStepUpForm
        action="other_admin"
        onVerified={() => {
          if (current.current !== pending.id) return;
          // Held before the prompt lets go, so nothing else can start in between.
          const done = hold?.();
          cancel();
          runToTheEnd(pending.retry, done);
        }}
      />
      <Button
        className="justify-self-start"
        onClick={dismiss}
        size="sm"
        type="button"
        variant="ghost"
      >
        Cancel this change
      </Button>
    </section>
  ) : null;
  return { ask, cancel, dismiss, isGone, prompt, waiting: pending !== null };
}
