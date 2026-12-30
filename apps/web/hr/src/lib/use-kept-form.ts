"use client";

import type { FormEvent, RefObject } from "react";
import { startTransition, useActionState, useEffect, useRef } from "react";

interface FormState {
  status: "idle" | "done" | "error";
}

/**
 * A form that keeps what was typed when saving fails. React empties a form after
 * every action, a refused one too; here only a saved one goes back to the values it
 * is given, and with `keep` not even that one. With scripts off the action still runs
 * as a plain form.
 */
export function useKeptForm<State extends FormState>(
  save: (state: Awaited<State>, data: FormData) => Promise<State>,
  idle: Awaited<State>,
  { keep = false }: { keep?: boolean } = {}
): {
  form: {
    action: (data: FormData) => void;
    onSubmit: (event: FormEvent<HTMLFormElement>) => void;
    ref: RefObject<HTMLFormElement | null>;
  };
  pending: boolean;
  state: Awaited<State>;
} {
  const ref = useRef<HTMLFormElement>(null);
  const [state, action, pending] = useActionState(save, idle);

  useEffect(() => {
    if (!keep && state.status === "done") {
      ref.current?.reset();
    }
  }, [keep, state]);

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) {
      // The button keeps the focus while it saves, so it can be pressed again.
      return;
    }
    const data = new FormData(event.currentTarget);
    // The button that was pressed, which FormData leaves out.
    const { submitter } = event.nativeEvent as SubmitEvent;
    if (submitter instanceof HTMLButtonElement && submitter.name) {
      data.set(submitter.name, submitter.value);
    }
    startTransition(() => action(data));
  };
  return { form: { action, onSubmit, ref }, pending, state };
}
