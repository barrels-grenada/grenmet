"use client";

import type { RemovalReason } from "@barrelsgd/api-client";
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
import { useId, useState, useTransition } from "react";
import { removeFromHandover } from "./actions";
import { REASONS } from "./handover-view";
import { NO_ANSWER } from "./no-answer";

/** For an administrator: take words about a person out of a signed handover. */
export function RemoveForm({ handoverId }: { handoverId: string }) {
  const id = useId();
  const [words, setWords] = useState("");
  const [reason, setReason] = useState<RemovalReason>("requested");
  const [sure, setSure] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <details className="border-t pt-4">
      <summary className="cursor-pointer text-sm">
        Remove a person's details
      </summary>
      <form
        className="space-y-3 pt-3"
        onSubmit={(event) => {
          event.preventDefault();
          setError(null);
          start(async () => {
            const outcome = await removeFromHandover(
              handoverId,
              words,
              reason
            ).catch(() => NO_ANSWER);
            if ("error" in outcome) {
              setError(outcome.error);
              return;
            }
            setWords("");
            setSure(false);
          });
        }}
      >
        <Field>
          <FieldLabel htmlFor={`${id}-words`}>Words to remove</FieldLabel>
          <Input
            aria-describedby={`${id}-hint`}
            autoComplete="off"
            id={`${id}-words`}
            maxLength={200}
            minLength={3}
            onChange={(event) => setWords(event.target.value)}
            required
            value={words}
          />
          <FieldDescription id={`${id}-hint`}>
            A name or a phone number, as it is written above. It is also removed
            from corrections of this handover, and wherever its faults and
            actions were carried over. The other words stay.
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-reason`}>Why</FieldLabel>
          <NativeSelect
            id={`${id}-reason`}
            onChange={(event) => setReason(event.target.value as RemovalReason)}
            value={reason}
          >
            {Object.entries(REASONS).map(([value, label]) => (
              <NativeSelectOption key={value} value={value}>
                {label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <label className="flex items-start gap-2 text-sm">
          <input
            checked={sure}
            className="mt-1"
            onChange={(event) => setSure(event.target.checked)}
            required
            type="checkbox"
          />
          I checked the words. This cannot be undone, and my name is recorded.
        </label>
        {error ? <FieldError>{error}</FieldError> : null}
        <Button disabled={pending} type="submit" variant="destructive">
          {pending ? "Removing…" : "Remove these words"}
        </Button>
      </form>
    </details>
  );
}
