"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@barrelsgd/ui/components/ui/field";
import { Input } from "@barrelsgd/ui/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@barrelsgd/ui/components/ui/native-select";
import Link from "next/link";
import { useActionState, useId } from "react";
import { saveAddressAction } from "@/app/profile/actions";
import { PageAccountField } from "@/components/page-account";
import type { AddressFormState } from "@/lib/profile-form";
import { ADDRESS_PURPOSE, PARISH_OPTIONS } from "@/lib/profile-form";

interface AddressFormProps {
  /** The stored address, or empty strings. */
  address: AddressFormState["values"];
  /** Inside the first-sign-in flow: a save goes on to the next step, and "Cancel" is "Skip". */
  onboarding?: boolean;
}

function TextField({
  autoComplete,
  error,
  id,
  label,
  maxLength,
  name,
  value,
}: {
  readonly autoComplete: string;
  readonly error: string | undefined;
  readonly id: string;
  readonly label: string;
  readonly maxLength: number;
  readonly name: string;
  readonly value: string;
}) {
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        aria-describedby={error ? `${id}-error` : undefined}
        aria-invalid={error ? true : undefined}
        autoComplete={autoComplete}
        defaultValue={value}
        id={id}
        maxLength={maxLength}
        name={name}
      />
      {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
    </Field>
  );
}

/**
 * The person's postal address in Grenada, saved by a server action. It works
 * without scripts: a plain form post, and "Skip" is a plain link. Removing it is
 * a second button on the same form.
 */
export function AddressForm({ address, onboarding }: AddressFormProps) {
  const initial: AddressFormState = {
    fieldErrors: {},
    formError: null,
    values: address,
  };
  const [state, action, pending] = useActionState(saveAddressAction, initial);
  const id = useId();
  const { fieldErrors, values } = state;
  const stored = Boolean(address.line_1);

  return (
    <form action={action} className="flex max-w-sm flex-col gap-4" noValidate>
      <PageAccountField />
      {onboarding ? <input name="onboarding" type="hidden" value="1" /> : null}
      <p className="text-muted-foreground text-sm" id={`${id}-purpose`}>
        {ADDRESS_PURPOSE}
      </p>
      <TextField
        autoComplete="address-line1"
        error={fieldErrors.line_1}
        id={`${id}-line1`}
        label="Street and number"
        maxLength={255}
        name="line_1"
        value={values.line_1}
      />
      <TextField
        autoComplete="address-line2"
        error={fieldErrors.line_2}
        id={`${id}-line2`}
        label="Apartment or building (optional)"
        maxLength={255}
        name="line_2"
        value={values.line_2}
      />
      <TextField
        autoComplete="address-level2"
        error={fieldErrors.town}
        id={`${id}-town`}
        label="Town or village"
        maxLength={100}
        name="town"
        value={values.town}
      />
      <Field data-invalid={fieldErrors.parish ? true : undefined}>
        <FieldLabel htmlFor={`${id}-parish`}>Parish or island</FieldLabel>
        <NativeSelect
          aria-describedby={
            fieldErrors.parish ? `${id}-parish-error` : undefined
          }
          aria-invalid={fieldErrors.parish ? true : undefined}
          defaultValue={values.parish}
          id={`${id}-parish`}
          name="parish"
        >
          <NativeSelectOption value="">Choose one</NativeSelectOption>
          {PARISH_OPTIONS.map((option) => (
            <NativeSelectOption key={option.value} value={option.value}>
              {option.label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <FieldDescription>The country is Grenada.</FieldDescription>
        {fieldErrors.parish ? (
          <FieldError id={`${id}-parish-error`}>
            {fieldErrors.parish}
          </FieldError>
        ) : null}
      </Field>
      {state.formError ? (
        <p className="text-destructive text-sm" role="alert">
          {state.formError}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-4">
        <Button disabled={pending} type="submit">
          {pending ? "Saving…" : "Save address"}
        </Button>
        {stored ? (
          <Button
            disabled={pending}
            name="intent"
            type="submit"
            value="remove"
            variant="outline"
          >
            Remove address
          </Button>
        ) : null}
        <Link
          className="inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline"
          href={onboarding ? "/welcome?step=dob" : "/profile"}
        >
          {onboarding ? "Skip" : "Cancel"}
        </Link>
      </div>
    </form>
  );
}
