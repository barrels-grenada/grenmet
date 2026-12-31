"use client";

import { unstable_rethrow } from "next/navigation";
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

/** The same for a form that makes a new entry each time: saving again would make another. */
export const TYPED_AFTER_NEW =
  "What you typed while it was saving is not part of it. It is still here for you to copy; saving again would make another entry.";

/** The same where the dates of two entries for one person cannot overlap. */
export const TYPED_AFTER_DATED =
  "What you typed while it was saving is not part of it. It is still here for you to copy. To add another entry, choose other dates.";

/** The connection went, or the server broke off: nobody knows what became of the save. */
export const NO_ANSWER =
  "There was no answer, so it may be saved or not. What you typed is still here. Check your connection and look whether it is saved before you try again.";

/**
 * A form that keeps what was typed when saving fails. React empties a form after
 * every action, a refused one too; here only a saved one goes back to the values it
 * is given, and with `keep` not even that one. What is typed while it is saving stays
 * too, and the message says so. So does everything when no answer comes back, where React
 * would show the error page instead of the form. With scripts off the action still runs
 * as a plain form.
 */
export function useKeptForm<State extends FormState>(
  save: (state: Awaited<State>, data: FormData) => Promise<State>,
  idle: Awaited<State>,
  { keep = false, typed = TYPED_ON }: { keep?: boolean; typed?: string } = {}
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
  // The plain form, which also works with scripts off: only the action itself will do there.
  const [plain, action, plainPending] = useActionState(save, idle);
  const [scripted, submit, submitPending] = useActionState(
    async (previous: Awaited<State>, data: FormData): Promise<State> => {
      try {
        return await save(previous === idle ? plain : previous, data);
      } catch (error) {
        // A redirect is thrown too.
        unstable_rethrow(error);
        return { ...previous, message: NO_ANSWER, status: "error" };
      }
    },
    idle
  );
  const state = scripted === idle ? plain : scripted;
  const pending = plainPending || submitPending;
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
    startTransition(() => submit(data));
  };
  return {
    form: { action, onSubmit, ref },
    pending,
    state:
      typedOn && state.status === "done"
        ? { ...state, message: `${state.message} ${typed}` }
        : state,
  };
}
