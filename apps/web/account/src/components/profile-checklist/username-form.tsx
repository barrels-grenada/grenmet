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
import { saveUsernameAction } from "@/app/profile/actions";
import { PageAccountField } from "@/components/page-account";
import type { UsernameFormState } from "@/lib/profile-form";
import { USERNAME_RULES, USERNAME_WARNING } from "@/lib/profile-form";

interface UsernameFormProps {
  /** The last day of the one allowed change, already formatted; null for the first choice. */
  changeAllowedUntil: string | null;
  current: string;
  /** `first`: the free first choice. `fix`: the one change that is left. */
  state: "first" | "fix";
  suggestions: readonly string[];
}

/**
 * The "Choose your username" step. The warning sits above the field and the save
 * button, so it is read before the first save. Errors sit beside the field.
 */
export function UsernameForm({
  changeAllowedUntil,
  current,
  state,
  suggestions,
}: UsernameFormProps) {
  const initial: UsernameFormState = {
    fieldErrors: {},
    formError: null,
    values: { username: state === "fix" ? current : "" },
  };
  const [formState, action, pending] = useActionState(
    saveUsernameAction,
    initial
  );
  const [typed, setTyped] = useState(formState.values.username);
  const fieldId = useId();
  const error = formState.fieldErrors.username;
  const first = state === "first";

  return (
    <form action={action} className="flex max-w-sm flex-col gap-4" noValidate>
      <PageAccountField />
      <p
        className="border-border bg-muted rounded-md border p-3 text-sm"
        role="note"
      >
        {first ? USERNAME_WARNING : null}
        {first ? null : (
          <>
            This is your one change. After it, only Barrels support can change
            your username, and the old one stays reserved for 90 days.
            {changeAllowedUntil
              ? ` You can change it until ${changeAllowedUntil}.`
              : null}
          </>
        )}
      </p>
      {first ? (
        <p className="text-muted-foreground text-sm">
          Your username is now <strong>@{current}</strong>. Keep it or choose
          your own.
        </p>
      ) : null}
      <Field data-invalid={error ? true : undefined}>
        <FieldLabel htmlFor={fieldId}>Username</FieldLabel>
        <Input
          aria-describedby={`${fieldId}-rules${error ? ` ${fieldId}-error` : ""}`}
          aria-invalid={error ? true : undefined}
          autoCapitalize="none"
          autoComplete="username"
          autoCorrect="off"
          id={fieldId}
          maxLength={64}
          name="username"
          onChange={(event) => setTyped(event.target.value)}
          required
          spellCheck={false}
          value={typed}
        />
        <p className="text-muted-foreground text-sm" id={`${fieldId}-rules`}>
          {USERNAME_RULES}
        </p>
        {error ? (
          <FieldError id={`${fieldId}-error`}>{error}</FieldError>
        ) : null}
      </Field>
      {first && suggestions.length > 0 ? (
        <div>
          <p className="text-sm font-medium">Suggestions</p>
          <ul className="mt-2 flex flex-wrap gap-2">
            {suggestions.map((suggestion) => (
              <li key={suggestion}>
                <button
                  className="border-border hover:bg-muted focus-visible:ring-ring inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-medium focus-visible:ring-2 focus-visible:outline-none"
                  onClick={() => setTyped(suggestion)}
                  type="button"
                >
                  {suggestion}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {formState.formError ? (
        <p className="text-destructive text-sm" role="alert">
          {formState.formError}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-4">
        <Button disabled={pending} type="submit">
          {pending ? "Saving…" : "Save username"}
        </Button>
        <Link
          className="inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline"
          href="/profile"
        >
          Cancel
        </Link>
      </div>
    </form>
  );
}
