"use client";

// Pieces shared by the settings forms: a labelled field and the result line.
// A refusal is role="alert" and a save is role="status"; both take focus so a
// screen reader and a keyboard user land on the outcome.

import { Label } from "@barrelsgd/ui/components/ui/label";
import Link from "next/link";
import type { FormEvent } from "react";
import { startTransition, useEffect, useRef } from "react";
import type { ActionState } from "@/lib/studio-action-state";
import { StudioConfirmItsYou } from "./confirm-its-you";

/**
 * Said about a service that is offered to customers but that no active person is
 * set to do: customers can pick it and then see no open times, and nothing else
 * tells the business. One wording for the Services list and the service's form.
 */
export function NobodyDoesNotice({ orgSlug }: { orgSlug: string }) {
  return (
    <p
      className="border-border rounded-lg border p-3 text-sm"
      data-testid="nobody-does-notice"
      role="status"
    >
      Nobody is set to do this, so customers see no times for it. Tick it for
      someone under{" "}
      <Link
        className="font-medium underline underline-offset-4"
        href={{ pathname: `/studio/${orgSlug}/people` }}
      >
        People
      </Link>
      , or untick &quot;Offered to customers&quot;.
    </p>
  );
}

export const INPUT = "h-11 text-base md:text-sm";
export const SELECT =
  "w-full [&_select]:h-11 [&_select]:text-base md:[&_select]:text-sm";

export function SettingsField({
  children,
  error,
  hint,
  id,
  label,
}: {
  children: (describedBy: string | undefined) => React.ReactNode;
  /** A message for this field from the last save; the input names it too. */
  error?: string | undefined;
  hint?: string | undefined;
  id: string;
  label: string;
}) {
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy =
    [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(" ") ||
    undefined;
  return (
    <div className="space-y-1">
      <Label className="font-medium" htmlFor={id}>
        {label}
      </Label>
      {children(describedBy)}
      {error ? (
        <p className="text-destructive text-sm font-medium" id={errorId}>
          {error}
        </p>
      ) : null}
      {hint ? (
        <p className="text-muted-foreground text-sm" id={hintId}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** A checkbox row with a 44 px target. */
export function SettingsCheck({
  defaultChecked,
  label,
  name,
}: {
  defaultChecked?: boolean;
  label: string;
  name: string;
}) {
  return (
    <Label className="min-h-11 items-center gap-3">
      <input
        className="accent-primary size-5"
        defaultChecked={defaultChecked}
        name={name}
        type="checkbox"
      />
      {label}
    </Label>
  );
}

export function SettingsResult({
  pending,
  state,
}: {
  pending: boolean;
  state: ActionState;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state.status !== "idle") {
      ref.current?.focus();
    }
  }, [state]);

  if (state.status === "error") {
    const confirming = state.kind === "confirm_required";
    return (
      <div className="space-y-3" ref={ref} tabIndex={-1}>
        <div
          className="border-destructive/40 bg-destructive/10 space-y-1 rounded-lg border p-3"
          role="alert"
        >
          <p className="font-semibold">{state.message}</p>
          <p className="text-muted-foreground">{state.nextStep}</p>
        </div>
        {confirming ? (
          <StudioConfirmItsYou
            key={state.message}
            onConfirmed={() =>
              // The save the person already asked for goes ahead; nothing is retyped.
              startTransition(() =>
                ref.current?.closest("form")?.requestSubmit()
              )
            }
          />
        ) : null}
      </div>
    );
  }
  return (
    <div ref={ref} role="status" tabIndex={-1}>
      {pending ? <span className="sr-only">Saving</span> : null}
      {state.status === "success" ? (
        <p className="border-border bg-muted rounded-lg border p-3 font-medium">
          {state.message}
        </p>
      ) : null}
    </div>
  );
}

/**
 * A submit handler that sends the form to its action without React 19's
 * automatic form reset, so a refused save keeps what the person typed. Forms
 * that should start blank after a save reset themselves on success.
 */
export function keepTyped(formAction: (data: FormData) => void) {
  return (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  };
}
