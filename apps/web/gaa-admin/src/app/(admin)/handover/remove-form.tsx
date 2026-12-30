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
import { useNamedAction } from "@/lib/page-account-client";
import type { Elsewhere } from "./actions";
import { removeFromHandover } from "./actions";
import { REASONS } from "./handover-view";
import { NO_ANSWER } from "./no-answer";

function Removed({ elsewhere }: { elsewhere: Elsewhere[] }) {
  if (elsewhere.length === 0) {
    return <p>Removed. No other handover holds these words.</p>;
  }
  return (
    <>
      <p>
        Removed here. These handovers still hold the same words. Open each one
        and remove them there too:
      </p>
      <ul className="list-disc pl-5">
        {elsewhere.map(({ id, page, title }) => (
          <li key={id}>
            <a
              className="underline underline-offset-4"
              href={`/handover?page=${page}&open=${id}#${id}`}
            >
              {title}
            </a>
          </li>
        ))}
      </ul>
    </>
  );
}

/** For an administrator: take words about a person out of a signed handover. */
export function RemoveForm({ handoverId }: { handoverId: string }) {
  const id = useId();
  const [words, setWords] = useState("");
  const [reason, setReason] = useState<RemovalReason>("requested");
  const [sure, setSure] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [elsewhere, setElsewhere] = useState<Elsewhere[] | null>(null);
  const [pending, start] = useTransition();
  const named = useNamedAction();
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
          setElsewhere(null);
          start(async () => {
            const outcome = await named((account) =>
              removeFromHandover(account, handoverId, words, reason)
            ).catch(() => NO_ANSWER);
            if ("error" in outcome) {
              setError(outcome.error);
              return;
            }
            setElsewhere(outcome.elsewhere);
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
            className="h-11"
            id={`${id}-words`}
            maxLength={200}
            minLength={3}
            onChange={(event) => setWords(event.target.value)}
            required
            value={words}
          />
          <FieldDescription id={`${id}-hint`}>
            Only a name or a phone number, as it is written above: without
            another word, a signed sentence can mean something else. It is also
            removed from corrections of this handover, and wherever its faults
            and actions were carried over. Other handovers stay as they are; you
            see afterwards which of them hold the same words.
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-reason`}>Why</FieldLabel>
          <NativeSelect
            className="[&_select]:h-11"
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
        <Button
          className="min-h-11"
          disabled={pending}
          type="submit"
          variant="destructive"
        >
          {pending ? "Removing…" : "Remove these words"}
        </Button>
        <div aria-live="polite" className="text-sm">
          {elsewhere ? <Removed elsewhere={elsewhere} /> : null}
        </div>
      </form>
    </details>
  );
}
