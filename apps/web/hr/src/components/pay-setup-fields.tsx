"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import type { ComponentProps, ReactNode } from "react";
import { useId } from "react";
import { AccountForm } from "@/components/account-form";
import {
  HiddenFields,
  SELECT_CLASS,
  SetupMessage,
} from "@/components/setup-field";
import type { SetupFormState } from "@/lib/setup-form-state";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import { TYPED_AFTER_NEW, TYPED_ON, useKeptForm } from "@/lib/use-kept-form";

/** The pieces of the payroll set-up forms. */

export interface Choice {
  label: string;
  value: string;
}

export function PayField({
  label,
  ...input
}: { label: string } & Omit<ComponentProps<typeof Input>, "id">) {
  const id = useId();
  return (
    <label className="space-y-1" htmlFor={id}>
      <span>{label}</span>
      <Input autoComplete="off" className="min-h-11" id={id} {...input} />
    </label>
  );
}

/** An amount or a percentage: figures on a phone's keyboard, but any text can be typed. */
export function FigureField(props: ComponentProps<typeof PayField>) {
  return <PayField inputMode="decimal" maxLength={20} {...props} />;
}

export function PaySelect({
  choices,
  label,
  ...select
}: { choices: Choice[]; label: string } & Omit<
  ComponentProps<"select">,
  "className" | "id"
>) {
  const id = useId();
  return (
    <label className="space-y-1" htmlFor={id}>
      <span>{label}</span>
      <select className={SELECT_CLASS} id={id} {...select}>
        {choices.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export const CHOOSE: Choice = { label: "Choose", value: "" };

export function DateFields({ hint }: { hint?: string }) {
  return (
    <>
      <PayField label="First day" name="effective_from" required type="date" />
      <PayField label="Last day (optional)" name="effective_to" type="date" />
      {hint ? <p className="text-muted-foreground">{hint}</p> : null}
    </>
  );
}

/**
 * The code that is asked for in the form itself, once its confirmation has run out. Not
 * required: whoever confirmed with a passkey in another tab leaves it empty.
 */
export function ConfirmField({ state }: { state: SetupFormState }) {
  return state.code ? (
    <PayField
      autoComplete="one-time-code"
      inputMode="numeric"
      label="Authenticator code"
      name="step_up_code"
    />
  ) : null;
}

/** One form of the payroll set-up: its fields, its button and what came of it. */
export function PaySetupForm({
  action,
  children,
  hidden,
  keep = false,
  label,
  onReset,
  orgSlug,
  typed = keep ? TYPED_ON : TYPED_AFTER_NEW,
}: {
  action: (state: SetupFormState, data: FormData) => Promise<SetupFormState>;
  children: ReactNode;
  hidden?: Record<string, string>;
  /** Keep what was typed after a save too: the form shows what is saved. */
  keep?: boolean;
  /** The button, and the name of the form. */
  label: string;
  /** After a save the fields go back to how they were: so must what depends on them. */
  onReset?: () => void;
  orgSlug: string;
  /** Said after a save when somebody typed on meanwhile. */
  typed?: string;
}) {
  const { form, pending, state } = useKeptForm(action, SETUP_FORM_IDLE, {
    keep,
    typed,
  });
  return (
    <AccountForm
      {...form}
      aria-label={label}
      className="grid max-w-md gap-4 text-sm"
      onReset={onReset}
      state={state}
    >
      <HiddenFields values={{ org_slug: orgSlug, ...hidden }} />
      {children}
      <ConfirmField state={state} />
      <Button
        className="min-h-11 w-fit aria-disabled:opacity-50"
        disabled={pending}
        focusableWhenDisabled
        type="submit"
      >
        {pending ? "Saving…" : label}
      </Button>
      <SetupMessage state={state} />
    </AccountForm>
  );
}

/** Keeps a long form out of the way until somebody wants it. */
export function AddPanel({
  children,
  title,
}: {
  children: ReactNode;
  title: string;
}) {
  return (
    <details>
      <summary className="flex min-h-11 w-fit cursor-pointer items-center text-sm font-medium underline underline-offset-4">
        {title}
      </summary>
      <div className="pt-2">{children}</div>
    </details>
  );
}
