"use client";

import type { RefObject } from "react";
import {
  useActionState,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from "react";
import {
  startPasskeyStepUpAction,
  verifyStepUpAction,
} from "@/app/(console)/step-up-actions";
import type { StepUpFormState } from "@/lib/step-up";
import {
  PASSKEY_PENDING_KEY,
  STEP_UP_CODE_PATTERN,
  STEP_UP_IDLE,
  stepUpMessage,
} from "@/lib/step-up";

const FIELD =
  "rounded-md border bg-background px-2.5 py-1.5 font-mono tracking-widest";
const BUTTON = "rounded-md border px-3 py-1.5 text-sm hover:bg-muted";

interface StepUpFormProps {
  /**
   * The host's action state that asked for the step-up (a new object per
   * refusal). Each new `attempt` opens a fresh form: no earlier result, focus
   * in the code input, and open again after a Cancel.
   */
  readonly attempt?: unknown;
  /** Called on Cancel after the form hides, for a host that owns the dismissal. */
  readonly onCancel?: () => void;
  /** Called when the code was right, for a host that shows the refusal itself. */
  readonly onVerified?: () => void;
  /** False for an action of superusers only: the API takes no passkey for those. */
  readonly passkey?: boolean;
}

/**
 * Where focus goes after Cancel: the element that had it when the form opened
 * (the host's submit button), else the page heading. The form itself is gone.
 */
function restoreFocus(opener: Element | null) {
  if (
    opener instanceof HTMLElement &&
    opener.isConnected &&
    opener !== document.body
  ) {
    opener.focus();
    return;
  }
  const heading = document.querySelector<HTMLElement>("main h1, h1");
  if (!heading) return;
  if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
  heading.focus();
}

/**
 * One attempt's form. Remounted per attempt, so its result starts empty. The
 * opener lives in `StepUpForm`, which outlives each attempt: it is set only to
 * an element outside this form, never the body. Under React StrictMode the
 * mount effect runs twice and the second run finds the code input; a remount
 * for a second refusal may find the body. Both keep the opener already known.
 */
function StepUpCodeForm({
  offerPasskey,
  onAgain,
  onDismiss,
  onVerified,
  opener,
}: {
  readonly onAgain: () => void;
  readonly offerPasskey: boolean;
  readonly onDismiss: () => void;
  readonly onVerified?: () => void;
  readonly opener: RefObject<HTMLElement | null>;
}) {
  const [state, action, pending] = useActionState<StepUpFormState, FormData>(
    verifyStepUpAction,
    STEP_UP_IDLE
  );
  const [passkey, passkeyAction, passkeyPending] = useActionState<
    StepUpFormState,
    FormData
  >(startPasskeyStepUpAction, STEP_UP_IDLE);
  const input = useRef<HTMLInputElement>(null);
  const section = useRef<HTMLElement>(null);
  const headingId = useId();
  const hintId = useId();

  useEffect(() => {
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      !section.current?.contains(active)
    ) {
      opener.current = active;
    }
    input.current?.focus();
  }, [opener]);

  const message = stepUpMessage(state);
  const verified = state.outcome === "verified";
  const tellHost = useEffectEvent(() => onVerified?.());

  // The code did its work, so its field goes: back to the button to press again.
  useEffect(() => {
    if (!verified) return;
    tellHost();
    restoreFocus(opener.current);
  }, [opener, verified]);

  // One alert region for both ways of confirming, so a screen reader hears one.
  const problem = message && !verified ? message : stepUpMessage(passkey);

  function rememberPasskeyStepUp() {
    // The return to the console redeems the request once, and only if this was sent.
    window.sessionStorage.setItem(PASSKEY_PENDING_KEY, "1");
  }

  function cancel() {
    onDismiss();
    restoreFocus(opener.current);
  }

  return (
    <section
      aria-labelledby={headingId}
      className="grid max-w-md gap-2 rounded-md border p-3 text-sm"
      ref={section}
    >
      <h2 className="font-semibold" id={headingId}>
        Confirm it's you
      </h2>
      {verified ? null : (
        <>
          <p className="text-muted-foreground" id={hintId}>
            This change needs a current code from your authenticator app
            {offerPasskey ? ", or your passkey" : ""}. The action is not
            repeated for you.
          </p>
          {offerPasskey ? (
            <form
              action={passkeyAction}
              className="flex flex-wrap items-center gap-2"
            >
              <button
                className={BUTTON}
                disabled={passkeyPending}
                onClick={rememberPasskeyStepUp}
                type="submit"
              >
                Use your passkey
              </button>
            </form>
          ) : null}
          <form action={action} className="flex flex-wrap items-end gap-2">
            <label className="grid gap-1">
              Authenticator code
              <input
                aria-describedby={hintId}
                autoComplete="one-time-code"
                className={FIELD}
                inputMode="numeric"
                minLength={6}
                name="code"
                pattern={STEP_UP_CODE_PATTERN}
                ref={input}
                required
                type="text"
              />
            </label>
            <button className={BUTTON} disabled={pending} type="submit">
              Verify code
            </button>
            <button className={BUTTON} onClick={cancel} type="button">
              Cancel
            </button>
          </form>
        </>
      )}
      <div className="grid justify-items-start gap-2">
        <p role="status">{verified ? message : null}</p>
        <p role="alert">{problem ? `Problem: ${problem}` : null}</p>
        {verified ? (
          <button className={BUTTON} onClick={onAgain} type="button">
            Enter another code
          </button>
        ) : null}
      </div>
    </section>
  );
}

/**
 * A six-digit authenticator code for a step-up. It verifies the code and stays on
 * the page. It never repeats the action that needed the step-up: the user submits
 * that form again once the result says "Verified for N minutes" (the window the
 * API granted). The code field is gone by then, and focus is back where it was.
 * "Enter another code" brings it back: a page that is redirected to its own address
 * for the next refusal looks the same, so this form cannot see that the window ended.
 * Focus moves to the code input when it opens and on every new refusal. The status and alert regions are always on the page and only filled
 * after a result, so screen readers announce it. Cancel hides the form and
 * returns focus to where it was.
 */
export function StepUpForm({
  attempt,
  onCancel,
  onVerified,
  passkey = true,
}: StepUpFormProps) {
  // A new attempt remounts the code form (`key`) and undoes a Cancel.
  const [current, setCurrent] = useState({
    attempt,
    dismissed: false,
    generation: 0,
  });
  // Where Cancel sends focus. Kept across attempts, so a remount cannot lose it.
  const opener = useRef<HTMLElement | null>(null);
  if (current.attempt !== attempt) {
    setCurrent({
      attempt,
      dismissed: false,
      generation: current.generation + 1,
    });
  }
  if (current.dismissed) return null;

  function dismiss() {
    setCurrent((previous) => ({ ...previous, dismissed: true }));
    onCancel?.();
  }

  function again() {
    setCurrent((previous) => ({
      ...previous,
      generation: previous.generation + 1,
    }));
  }

  return (
    <StepUpCodeForm
      key={current.generation}
      offerPasskey={passkey}
      onAgain={again}
      onDismiss={dismiss}
      onVerified={onVerified}
      opener={opener}
    />
  );
}
