"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Field,
  FieldError,
  FieldLabel,
} from "@barrelsgd/ui/components/ui/field";
import { Input } from "@barrelsgd/ui/components/ui/input";
import Link from "next/link";
import { useActionState, useId, useState } from "react";
import { saveNameAction } from "@/app/profile/actions";
import { PageAccountField } from "@/components/page-account";
import type { NameFormState } from "@/lib/profile-form";

interface NameFormProps {
  firstName: string;
  lastName: string;
  /** Ask once for the newsletter, unticked: only in the flow, for a proven address. */
  offerNewsletter?: boolean;
  /** Inside the first-sign-in flow: a save goes on to the next step, and "Cancel" is "Skip". */
  onboarding?: boolean;
}

/** First and last name, saved by a server action. Errors sit beside their field. */
export function NameForm({
  firstName,
  lastName,
  offerNewsletter,
  onboarding,
}: NameFormProps) {
  const initial: NameFormState = {
    fieldErrors: {},
    formError: null,
    values: { first_name: firstName, last_name: lastName },
  };
  const [state, action, pending] = useActionState(saveNameAction, initial);
  const firstId = useId();
  const lastId = useId();
  const newsletterId = useId();
  // Kept here: a refused name resets the form, and the choice must not go with it.
  const [newsletter, setNewsletter] = useState(false);
  const firstError = state.fieldErrors.first_name;
  const lastError = state.fieldErrors.last_name;

  return (
    <form action={action} className="flex max-w-sm flex-col gap-4" noValidate>
      <PageAccountField />
      {onboarding ? <input name="onboarding" type="hidden" value="1" /> : null}
      <Field data-invalid={firstError ? true : undefined}>
        <FieldLabel htmlFor={firstId}>First name</FieldLabel>
        <Input
          aria-describedby={firstError ? `${firstId}-error` : undefined}
          aria-invalid={firstError ? true : undefined}
          autoComplete="given-name"
          defaultValue={state.values.first_name}
          id={firstId}
          maxLength={100}
          name="first_name"
          required
        />
        {firstError ? (
          <FieldError id={`${firstId}-error`}>{firstError}</FieldError>
        ) : null}
      </Field>
      <Field data-invalid={lastError ? true : undefined}>
        <FieldLabel htmlFor={lastId}>Last name (optional)</FieldLabel>
        <Input
          aria-describedby={lastError ? `${lastId}-error` : undefined}
          aria-invalid={lastError ? true : undefined}
          autoComplete="family-name"
          defaultValue={state.values.last_name}
          id={lastId}
          maxLength={100}
          name="last_name"
        />
        {lastError ? (
          <FieldError id={`${lastId}-error`}>{lastError}</FieldError>
        ) : null}
      </Field>
      {offerNewsletter ? (
        <label
          className="flex min-h-11 items-center gap-3 text-sm"
          htmlFor={newsletterId}
        >
          <input
            checked={newsletter}
            className="accent-primary size-5 shrink-0"
            id={newsletterId}
            name="newsletter"
            onChange={(event) => setNewsletter(event.target.checked)}
            type="checkbox"
          />
          <span>Send me the Barrels newsletter</span>
        </label>
      ) : null}
      {state.formError ? (
        <p className="text-destructive text-sm" role="alert">
          {state.formError}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-4">
        <Button disabled={pending} type="submit">
          {pending ? "Saving…" : "Save name"}
        </Button>
        <Link
          className="inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline"
          href={onboarding ? "/welcome?step=preferred" : "/profile"}
        >
          {onboarding ? "Skip" : "Cancel"}
        </Link>
      </div>
    </form>
  );
}
