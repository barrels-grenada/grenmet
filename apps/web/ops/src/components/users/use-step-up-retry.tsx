"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import type { ReactNode, RefObject } from "react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { CodeForm } from "./code-form";
import {
  STEP_UP_CANCELLED_MESSAGE,
  STEP_UP_NOT_MADE_MESSAGE,
} from "./superuser-action-error";

/** Sends the refused change again. */
type Retry = () => void;

/**
 * The prompt for a change that the API refused with `step_up_required`: `ask(retry)`
 * shows the code form as `prompt`, and a correct code runs `retry` once. Lock the
 * fields while `waiting`, so that what is shown is what is sent. A screen can close
 * while its change waits, or before the refusal arrives; a toast then says that the
 * change was not made. `focusAfter` gets the keyboard focus when the prompt goes.
 */
export function useStepUpRetry(focusAfter: RefObject<HTMLElement | null>): {
  ask: (retry: Retry) => void;
  /** What the Cancel button does, for a dialog that closes with the prompt open. */
  dismiss: () => void;
  /** The screen was closed: what is written on it now, nobody reads. */
  isGone: () => boolean;
  prompt: ReactNode;
  waiting: boolean;
} {
  const [pending, setPending] = useState<{ id: number; retry: Retry } | null>(
    null
  );
  // Each question gets a blank form, even if a retry asks again immediately.
  const current = useRef(0);
  const gone = useRef(false);
  const waits = useRef(false);

  const ask = useCallback((retry: Retry) => {
    if (gone.current) {
      toast.info(STEP_UP_NOT_MADE_MESSAGE);
      return;
    }
    current.current += 1;
    waits.current = true;
    setPending({ id: current.current, retry });
  }, []);
  const end = useCallback(() => {
    current.current += 1;
    waits.current = false;
    setPending(null);
  }, []);
  const dismiss = useCallback(() => {
    if (!waits.current) return;
    end();
    toast.info(STEP_UP_CANCELLED_MESSAGE);
  }, [end]);
  const isGone = useCallback(() => gone.current, []);

  const focusPrompt = useCallback(
    (section: HTMLElement | null) => {
      if (!section) return;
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

  // The change ends with the screen that asked for it.
  useLayoutEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      if (!waits.current) return;
      end();
      toast.info(STEP_UP_NOT_MADE_MESSAGE);
    };
  }, [end]);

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
      </p>
      <CodeForm
        onVerified={() => {
          if (current.current !== pending.id) return;
          end();
          pending.retry();
        }}
      />
      <Button
        className="justify-self-start"
        onClick={dismiss}
        type="button"
        variant="ghost"
      >
        Cancel this change
      </Button>
    </section>
  ) : null;

  return { ask, dismiss, isGone, prompt, waiting: pending !== null };
}
