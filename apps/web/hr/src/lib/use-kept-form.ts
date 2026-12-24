"use client";

import type { FormEvent, RefObject } from "react";
import { startTransition, useActionState, useEffect, useRef } from "react";
import type { SetupFormState } from "@/lib/setup-form-state";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";

/**
 * A setup form that keeps what was typed when saving fails. React empties a form
 * after every action, a refused one too; here only a saved one goes back to the
 * values it is given. With scripts off the action still runs as a plain form.
 */
export function useKeptForm(
  save: (state: SetupFormState, data: FormData) => Promise<SetupFormState>
): {
  form: {
    action: (data: FormData) => void;
    onSubmit: (event: FormEvent<HTMLFormElement>) => void;
    ref: RefObject<HTMLFormElement | null>;
  };
  pending: boolean;
  state: SetupFormState;
} {
  const ref = useRef<HTMLFormElement>(null);
  const [state, action, pending] = useActionState(save, SETUP_FORM_IDLE);

  useEffect(() => {
    if (state.status === "done") {
      ref.current?.reset();
    }
  }, [state]);

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => action(data));
  };
  return { form: { action, onSubmit, ref }, pending, state };
}
