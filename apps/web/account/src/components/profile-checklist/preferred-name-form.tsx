"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@barrelsgd/ui/components/ui/field";
import { Input } from "@barrelsgd/ui/components/ui/input";
import Link from "next/link";
import { useActionState, useId } from "react";
import { savePreferredNameAction } from "@/app/profile/actions";
import { PageAccountField } from "@/components/page-account";
import type { PreferredNameFormState } from "@/lib/profile-form";

interface PreferredNameFormProps {
  /** The stored preferred name, or empty. */
  preferredName: string;
}

/** The onboarding step for what the account calls the person. Blank removes it. */
export function PreferredNameForm({ preferredName }: PreferredNameFormProps) {
  const initial: PreferredNameFormState = {
    fieldErrors: {},
    formError: null,
    values: { preferred_name: preferredName },
  };
  const [state, action, pending] = useActionState(
    savePreferredNameAction,
    initial
  );
  const id = useId();
  const error = state.fieldErrors.preferred_name;
  const describedBy = error ? `${id}-help ${id}-error` : `${id}-help`;

  return (
    <form action={action} className="flex max-w-sm flex-col gap-4" noValidate>
      <PageAccountField />
      <Field data-invalid={error ? true : undefined}>
        <FieldLabel htmlFor={id}>Preferred name (optional)</FieldLabel>
        <FieldDescription id={`${id}-help`}>
          A nickname or the name you go by. Leave it blank to use your first
          name.
        </FieldDescription>
        <Input
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
          autoComplete="nickname"
          defaultValue={state.values.preferred_name}
          id={id}
          maxLength={100}
          name="preferred_name"
        />
        {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
      </Field>
      {state.formError ? (
        <p className="text-destructive text-sm" role="alert">
          {state.formError}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-4">
        <Button disabled={pending} type="submit">
          {pending ? "Saving…" : "Save preferred name"}
        </Button>
        <Link
          className="inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline"
          href="/welcome?step=phone"
        >
          Skip
        </Link>
      </div>
    </form>
  );
}
