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
  /** Said when the screen goes away before the code: for whom, and what, was not made. */
  notMade?: string;
  /** Clears what the refused change left on the screen, also when the screen goes away. */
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
 * A screen can close while its change waits, or before the refusal arrives. Nobody can
 * answer there: a toast then says that the change was not made. Give `notMade` to say it
 * for whom, and look at `isGone()` to say it for a second refusal too.
 * The code field takes keyboard focus and gives it back to the initiating control.
 * Give a stable `focusAfter` nearby in case the control cannot take focus.
 * Give `offerPasskey: false` where only superusers are asked: the API takes no passkey
 * from them, so the button would only take them off the page.
 */
export function useStepUpRetry(
  focusAfter: RefObject<HTMLElement | null>,
  { offerPasskey = true }: { offerPasskey?: boolean } = {}
): {
  ask: (retry: Retry, options?: CancelOptions) => void;
  cancel: () => void;
  /** What the Cancel button does, for a dialog that closes with the prompt open. */
  dismiss: () => void;
  /** The screen was closed: what is written on it now, nobody reads. */
  isGone: () => boolean;
  /** Ends a waiting change because its dialog closes, and says that it was not made. */
  leave: () => void;
  prompt: ReactNode;
  waiting: boolean;
} {
  const [pending, setPending] = useState<
    (CancelOptions & { id: number; retry: Retry; opener?: HTMLElement }) | null
  >(null);
  // In a dialog that makes one change at a time, a waiting change is still under way.
  const hold = useHoldOneChange();
  const release = useRef<(() => void) | undefined>(undefined);
  // Each question gets a blank form, even if a retry asks again immediately.
  const current = useRef(0);
  const gone = useRef(false);
  const promptSection = useRef<HTMLElement | null>(null);
  // What to say and do when the screen goes away now. Null while nothing waits.
  const farewell = useRef<{ onCancel?: () => void; words: string } | null>(
    null
  );
  const ask = useCallback(
    (retry: Retry, options?: CancelOptions) => {
      const words = options?.notMade ?? STEP_UP_NOT_MADE_MESSAGE;
      if (gone.current) {
        toast.info(words);
        return;
      }
      current.current += 1;
      release.current?.();
      release.current = hold?.();
      farewell.current = { onCancel: options?.onCancel, words };
      const active = document.activeElement;
      const opener =
        active instanceof HTMLElement &&
        active !== document.body &&
        !promptSection.current?.contains(active)
          ? active
          : undefined;
      const id = current.current;
      setPending((previous) => ({
        ...options,
        id,
        retry,
        opener: opener ?? previous?.opener,
      }));
    },
    [hold]
  );
  const cancel = useCallback(() => {
    current.current += 1;
    release.current?.();
    release.current = undefined;
    farewell.current = null;
    setPending(null);
  }, []);
  const leave = useCallback(() => {
    const waiting = farewell.current;
    cancel();
    if (!waiting) return;
    toast.info(waiting.words);
    waiting.onCancel?.();
  }, [cancel]);
  const opener = pending?.opener;
  const focusPrompt = useCallback(
    (section: HTMLElement | null) => {
      if (!section) return;
      promptSection.current = section;
      section.querySelector<HTMLInputElement>('input[name="code"]')?.focus();
      return () => {
        promptSection.current = null;
        const active = document.activeElement;
        if (active === document.body || section.contains(active)) {
          opener?.focus();
          if (document.activeElement !== opener) focusAfter.current?.focus();
        }
      };
    },
    [focusAfter, opener]
  );
  const isGone = useCallback(() => gone.current, []);
  // The change ends with the screen that asked for it.
  useLayoutEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      leave();
    };
  }, [leave]);
  function dismiss() {
    if (!pending) return;
    cancel();
    toast.info(STEP_UP_CANCELLED_MESSAGE);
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
        authenticator app and it will go ahead.
        {offerPasskey
          ? " Using your passkey leaves this page, so anything typed here is lost."
          : null}
      </p>
      <PayrollStepUpForm
        action="other_admin"
        offerPasskey={offerPasskey}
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
  return {
    ask,
    cancel,
    dismiss,
    isGone,
    leave,
    prompt,
    waiting: pending !== null,
  };
}
