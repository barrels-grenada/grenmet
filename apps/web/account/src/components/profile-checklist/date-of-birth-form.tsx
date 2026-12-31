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
import { saveDateOfBirthAction } from "@/app/profile/actions";
import { PageAccountField } from "@/components/page-account";
import type { DateOfBirthFormState } from "@/lib/profile-form";
import { DOB_PURPOSE, DOB_RULES } from "@/lib/profile-form";

interface DateOfBirthFormProps {
  /** The stored date (YYYY-MM-DD), or empty. */
  dateOfBirth: string;
  /** True once a date was set and then removed: the person cannot add one again. */
  locked: boolean;
  /** Inside the first-sign-in flow: a save goes on to the next step, and "Cancel" is "Skip". */
  onboarding?: boolean;
}

/**
 * One date field, saved by a server action. A person who removed their date
 * sees why they cannot add one, and the form is not offered.
 */
export function DateOfBirthForm({
  dateOfBirth,
  locked,
  onboarding,
}: DateOfBirthFormProps) {
  const initial: DateOfBirthFormState = {
    fieldErrors: {},
    formError: null,
    values: { date_of_birth: dateOfBirth },
  };
  const [state, action, pending] = useActionState(
    saveDateOfBirthAction,
    initial
  );
  const id = useId();
  const error = state.fieldErrors.date_of_birth;
  const describedBy = error ? `${id}-help ${id}-error` : `${id}-help`;

  if (locked) {
    return (
      <div className="flex max-w-sm flex-col gap-4">
        <p className="text-sm">
          You removed your date of birth, so you cannot add one again yourself.
          Contact Barrels support if you need to.
        </p>
        <Link
          className="inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline"
          href="/profile"
        >
          Back to personal info
        </Link>
      </div>
    );
  }

  return (
    <form action={action} className="flex max-w-sm flex-col gap-4" noValidate>
      <PageAccountField />
      {onboarding ? <input name="onboarding" type="hidden" value="1" /> : null}
      <Field data-invalid={error ? true : undefined}>
        <FieldLabel htmlFor={id}>Date of birth</FieldLabel>
        <FieldDescription id={`${id}-help`}>
          {DOB_PURPOSE} {DOB_RULES}
        </FieldDescription>
        <Input
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
          autoComplete="bday"
          defaultValue={state.values.date_of_birth}
          id={id}
          name="date_of_birth"
          type="date"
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
          {pending ? "Saving…" : "Save date of birth"}
        </Button>
        {dateOfBirth && !onboarding ? (
          <Button
            disabled={pending}
            name="intent"
            type="submit"
            value="remove"
            variant="outline"
          >
            Remove date of birth
          </Button>
        ) : null}
        <Link
          className="inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline"
          href={onboarding ? "/welcome?step=photo" : "/profile"}
        >
          {onboarding ? "Skip" : "Cancel"}
        </Link>
      </div>
    </form>
  );
}
