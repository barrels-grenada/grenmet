"use client";

import type { FormEvent, RefObject } from "react";
import {
  startTransition,
  useActionState,
  useEffect,
  useRef,
  useState,
} from "react";

interface FormState {
  message: string;
  status: "idle" | "done" | "error";
}

/** Added to "saved" when somebody typed on while it was saving. */
export const TYPED_ON =
  "What you typed while it was saving is still here, but not saved yet.";

/**
 * A form that keeps what was typed when saving fails. React empties a form after
 * every action, a refused one too; here only a saved one goes back to the values it
 * is given, and with `keep` not even that one. What is typed while it is saving stays
 * too, and the message says so. With scripts off the action still runs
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
  // Whether a field was changed since the last save began, and what that means for its answer.
  const touched = useRef(false);
  const [typedOn, setTypedOn] = useState(false);

  useEffect(() => {
    if (state.status !== "done") {
      return;
    }
    if (touched.current) {
      setTypedOn(true);
    } else if (!keep) {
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
    touched.current = false;
    setTypedOn(false);
    const note = () => {
      touched.current = true;
    };
    event.currentTarget.addEventListener("input", note, { once: true });
    event.currentTarget.addEventListener("change", note, { once: true });
    startTransition(() => action(data));
  };
  return {
    form: { action, onSubmit, ref },
    pending,
    state:
      typedOn && state.status === "done"
        ? { ...state, message: `${state.message} ${TYPED_ON}` }
        : state,
  };
}
